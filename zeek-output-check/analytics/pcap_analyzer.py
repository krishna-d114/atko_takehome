
import argparse
import contextlib
import io
import json
import re
import shutil
import subprocess
import sys
import tempfile

from bisect import bisect_right
from collections import defaultdict, Counter
from pathlib import Path
from urllib.parse import urlsplit, parse_qs

from metrics import (
    calculate_metrics as calculate_traffic_metrics,
    calculate_latency_metrics,
    load_json_log,
)


# --------------------------------------------------
# CONFIGURATION
# --------------------------------------------------

DEFAULT_BURST_THRESHOLD = 25.0

SENSITIVE_PATTERNS = {
    "email": re.compile(
        r"\bsynthetic\.user\.\d+@example\.test\b",
        re.IGNORECASE,
    ),
    "phone": re.compile(r"\b202-555-01\d{2}\b"),
    "ssn": re.compile(r"\b000-\d{2}-\d{4}\b"),
}


# --------------------------------------------------
# ZEEK JSON READING
# --------------------------------------------------

def load_zeek_json(path):
    records = []

    if not path.exists():
        raise FileNotFoundError(f"Expected Zeek log not found: {path}")

    with path.open("r", encoding="utf-8") as file:
        for line_number, line in enumerate(file, start=1):
            line = line.strip()

            if not line or line.startswith("#"):
                continue

            try:
                records.append(json.loads(line))
            except json.JSONDecodeError as error:
                raise ValueError(
                    f"Invalid JSON in {path}, line {line_number}: {error}"
                )

    return records


# --------------------------------------------------
# HTTP TRANSACTIONS
# --------------------------------------------------

def build_transactions(http_records):
    transactions = []
    transactions_by_uid = defaultdict(list)
    seen = set()

    for row in http_records:
        uid = row.get("uid")
        ts = row.get("ts")
        depth = row.get("trans_depth")

        if uid is None or ts is None or depth is None:
            continue

        key = (uid, int(depth))

        if key in seen:
            continue

        seen.add(key)

        transaction = {
            "uid": uid,
            "trans_depth": int(depth),
            "ts": float(ts),
            "method": row.get("method", "UNKNOWN"),
            "uri": row.get("uri", ""),
            "status_code": row.get("status_code"),
            "request_body_chunks": [],
            "response_body_chunks": [],
        }

        transactions.append(transaction)
        transactions_by_uid[uid].append(transaction)

    for uid in transactions_by_uid:
        transactions_by_uid[uid].sort(key=lambda item: item["ts"])

    transactions.sort(key=lambda item: item["ts"])

    return transactions, transactions_by_uid


# --------------------------------------------------
# BODY RECONSTRUCTION
# --------------------------------------------------

def attach_body_chunks(transactions_by_uid, body_records):
    transaction_timestamps = {
        uid: [transaction["ts"] for transaction in transactions]
        for uid, transactions in transactions_by_uid.items()
    }

    mapped_chunks = 0
    orphan_chunks = 0
    request_chunks = 0
    response_chunks = 0

    for row in body_records:
        uid = row.get("uid")
        timestamp = row.get("ts")
        data = row.get("data")

        if uid not in transactions_by_uid or timestamp is None:
            orphan_chunks += 1
            continue

        transactions = transactions_by_uid[uid]
        timestamps = transaction_timestamps[uid]

        index = bisect_right(timestamps, float(timestamp)) - 1

        if index < 0 or not isinstance(data, str):
            orphan_chunks += 1
            continue

        transaction = transactions[index]

        if row.get("is_orig") is True:
            transaction["request_body_chunks"].append(data)
            request_chunks += 1
        elif row.get("is_orig") is False:
            transaction["response_body_chunks"].append(data)
            response_chunks += 1
        else:
            orphan_chunks += 1
            continue

        mapped_chunks += 1

    for transactions in transactions_by_uid.values():
        for transaction in transactions:
            transaction["request_body"] = "".join(
                transaction["request_body_chunks"]
            )
            transaction["response_body"] = "".join(
                transaction["response_body_chunks"]
            )

    return {
        "mapped_chunks": mapped_chunks,
        "orphan_chunks": orphan_chunks,
        "request_chunks": request_chunks,
        "response_chunks": response_chunks,
    }


# --------------------------------------------------
# SENSITIVE DATA DETECTION
# --------------------------------------------------

def detect_sensitive_data(transactions):
    sensitive_request_keys = set()
    sensitive_response_keys = set()
    sensitive_transaction_keys = set()
    type_counts = Counter()

    for transaction in transactions:
        key = (transaction["uid"], transaction["trans_depth"])

        request_body = transaction.get("request_body", "")
        response_body = transaction.get("response_body", "")

        request_types = set()
        response_types = set()

        for data_type, pattern in SENSITIVE_PATTERNS.items():
            if pattern.search(request_body):
                request_types.add(data_type)

            if pattern.search(response_body):
                response_types.add(data_type)

        all_types = request_types | response_types

        if request_types:
            sensitive_request_keys.add(key)

        if response_types:
            sensitive_response_keys.add(key)

        if all_types:
            sensitive_transaction_keys.add(key)

            for data_type in all_types:
                type_counts[data_type] += 1

    return {
        "request_keys": sensitive_request_keys,
        "response_keys": sensitive_response_keys,
        "transaction_keys": sensitive_transaction_keys,
        "type_counts": type_counts,
    }


# --------------------------------------------------
# BURST DETECTION
# --------------------------------------------------

def get_actor_id(uri):
    try:
        query = parse_qs(urlsplit(uri).query)
        values = query.get("actor_id")

        return values[0] if values else None

    except (ValueError, TypeError):
        return None


def detect_bursts(transactions, threshold):
    actors = defaultdict(list)

    for transaction in transactions:
        actor_id = get_actor_id(transaction["uri"])

        if actor_id is not None:
            actors[actor_id].append(transaction)

    actor_results = {}
    all_burst_keys = set()
    flagged_burst_keys = set()

    for actor_id, requests in actors.items():
        requests.sort(key=lambda item: item["ts"])

        timestamps = [request["ts"] for request in requests]

        elapsed = timestamps[-1] - timestamps[0]

        if len(requests) <= 1:
            rate = 0.0
        elif elapsed <= 0:
            rate = float("inf")
        else:
            rate = (len(requests) - 1) / elapsed

        flagged = rate > threshold

        request_keys = {
            (request["uid"], request["trans_depth"])
            for request in requests
        }

        all_burst_keys.update(request_keys)

        if flagged:
            flagged_burst_keys.update(request_keys)

        actor_results[actor_id] = {
            "requests": len(requests),
            "elapsed_seconds": elapsed,
            "requests_per_second": rate,
            "flagged": flagged,
        }

    return {
        "actors": actor_results,
        "burst_keys": all_burst_keys,
        "flagged_burst_keys": flagged_burst_keys,
    }


# --------------------------------------------------
# SECURITY METRICS
# --------------------------------------------------

def calculate_security_metrics(transactions, sensitive, bursts):
    total_requests = len(transactions)

    sensitive_keys = sensitive["transaction_keys"]
    burst_keys = bursts["burst_keys"]

    invalid_keys = sensitive_keys | burst_keys
    overlap = sensitive_keys & burst_keys

    return {
        "total_requests": total_requests,
        "valid_requests": total_requests - len(invalid_keys),
        "sensitive_requests": len(sensitive_keys),
        "burst_requests": len(burst_keys),
        "flagged_burst_users": sum(
            1 for actor in bursts["actors"].values()
            if actor["flagged"]
        ),
        "flagged_burst_requests": len(bursts["flagged_burst_keys"]),
        "invalid_union": len(invalid_keys),
        "category_overlap": len(overlap),
    }


# --------------------------------------------------
# TRAFFIC ANALYTICS
# --------------------------------------------------

def build_traffic_result(http_records, latency_path):
    traffic = calculate_traffic_metrics(http_records)

    # Convert method counts into the format expected by the frontend.
    total = traffic["overview"]["total_requests"]

    raw_methods = traffic["methods"]

    traffic["methods"] = {
        method: {
            "count": count,
            "percentage": round(count / total * 100, 2) if total else 0,
        }
        for method, count in raw_methods.items()
    }

    # Latency is optional until its Zeek log generation is verified.
    if latency_path.exists():
        latency_records = load_json_log(latency_path)
    else:
        latency_records = []

    traffic["latency"] = calculate_latency_metrics(latency_records)

    traffic["validation"] = {
        "http_transactions": len(http_records),
        "latency_records": len(latency_records),
        "counts_match": len(http_records) == len(latency_records),
    }

    return traffic


# --------------------------------------------------
# COMBINED RESULT
# --------------------------------------------------

def build_result(
    pcap_path,
    body_stats,
    sensitive,
    bursts,
    metrics,
    threshold,
    traffic_metrics,
):
    actors = {}

    for actor_id, result in sorted(bursts["actors"].items()):
        rate = result["requests_per_second"]

        actors[actor_id] = {
            "requests": result["requests"],
            "elapsed_seconds": round(result["elapsed_seconds"], 6),
            "requests_per_second": (
                None if rate == float("inf") else round(rate, 2)
            ),
            "rate_is_infinite": rate == float("inf"),
            "flagged": result["flagged"],
        }

    security_result = {
        "overview": {
            "total_requests": metrics["total_requests"],
            "valid_requests": metrics["valid_requests"],
            "flagged_requests": metrics["invalid_union"],
        },
        "sensitive_data": {
            "total": metrics["sensitive_requests"],
            "request_body_matches": len(sensitive["request_keys"]),
            "response_body_matches": len(sensitive["response_keys"]),
            "types": {
                data_type: sensitive["type_counts"].get(data_type, 0)
                for data_type in ("email", "phone", "ssn")
            },
        },
        "burst_detection": {
            "burst_requests": metrics["burst_requests"],
            "flagged_users": metrics["flagged_burst_users"],
            "requests_from_flagged_users": metrics["flagged_burst_requests"],
            "threshold_requests_per_second": threshold,
            "actors": actors,
        },
        "validation": {
            "invalid_union": metrics["invalid_union"],
            "category_overlap": metrics["category_overlap"],
            "total_classified": (
                metrics["valid_requests"] + metrics["invalid_union"]
            ),
        },
        "body_reconstruction": body_stats,
    }

    return {
        "file": Path(pcap_path).name,
        "traffic_analytics": traffic_metrics,
        "security_analytics": security_result,
    }


# --------------------------------------------------
# REPORT
# --------------------------------------------------

def print_report(pcap_path, transactions, body_stats, metrics):
    print("\n" + "=" * 55)
    print("              PCAP SECURITY ANALYZER")
    print("=" * 55)

    print(f"\nPCAP: {pcap_path}")
    print(f"Total HTTP transactions: {metrics['total_requests']}")
    print(f"Valid requests: {metrics['valid_requests']}")
    print(f"Flagged requests: {metrics['invalid_union']}")
    print(f"Sensitive requests: {metrics['sensitive_requests']}")
    print(f"Burst requests: {metrics['burst_requests']}")
    print(f"Flagged burst users: {metrics['flagged_burst_users']}")
    print(f"Mapped body chunks: {body_stats['mapped_chunks']}")
    print(f"Orphan body chunks: {body_stats['orphan_chunks']}")
    print("=" * 55)


# --------------------------------------------------
# MAIN ANALYZER
# --------------------------------------------------

def analyze_pcap(pcap_path, zeek_script, burst_threshold):
    if shutil.which("zeek") is None:
        raise RuntimeError(
            "Zeek was not found. Make sure Zeek is installed and available in PATH."
        )

    if not pcap_path.exists():
        raise FileNotFoundError(f"PCAP file not found: {pcap_path}")

    if not zeek_script.exists():
        raise FileNotFoundError(f"Zeek script not found: {zeek_script}")

    print(f"Analyzing PCAP: {pcap_path}")
    print("Running Zeek extraction...")

    with tempfile.TemporaryDirectory(
        prefix="akto-pcap-analysis-"
    ) as temporary_directory:

        output_directory = Path(temporary_directory)

        command = [
            "zeek",
            "-C",
            "-r",
            str(pcap_path),
            str(zeek_script),
            "LogAscii::use_json=T",
        ]

        result = subprocess.run(
            command,
            cwd=output_directory,
            capture_output=True,
            text=True,
            check=False,
        )

        if result.returncode != 0:
            raise RuntimeError(
                "Zeek extraction failed.\n" + result.stderr
            )

        http_path = output_directory / "http.log"
        bodies_path = output_directory / "http_bodies.log"
        latency_path = output_directory / "http_latency.log"

        print("Zeek extraction completed.")

        http_records = load_zeek_json(http_path)
        body_records = load_zeek_json(bodies_path)

        print(f"Loaded HTTP records: {len(http_records)}")
        print(f"Loaded body chunks: {len(body_records)}")

        # Traffic analytics uses the same HTTP records.
        traffic_metrics = build_traffic_result(
            http_records,
            latency_path,
        )

        # Existing security pipeline.
        transactions, transactions_by_uid = build_transactions(
            http_records
        )

        body_stats = attach_body_chunks(
            transactions_by_uid,
            body_records,
        )

        sensitive = detect_sensitive_data(transactions)

        bursts = detect_bursts(
            transactions,
            burst_threshold,
        )

        security_metrics = calculate_security_metrics(
            transactions,
            sensitive,
            bursts,
        )

        print_report(
            pcap_path,
            transactions,
            body_stats,
            security_metrics,
        )

        return build_result(
            pcap_path,
            body_stats,
            sensitive,
            bursts,
            security_metrics,
            burst_threshold,
            traffic_metrics,
        )


# --------------------------------------------------
# CLI
# --------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Analyze an HTTP PCAP using Zeek."
    )

    parser.add_argument("pcap", help="Path to the PCAP file.")

    parser.add_argument(
        "--burst-threshold",
        type=float,
        default=DEFAULT_BURST_THRESHOLD,
    )

    parser.add_argument(
        "--zeek-script",
        default=None,
        help="Optional path to capture-bodies.zeek.",
    )

    parser.add_argument(
        "--json",
        action="store_true",
        help="Print structured JSON.",
    )

    args = parser.parse_args()

    if args.burst_threshold <= 0:
        parser.error("--burst-threshold must be greater than zero.")

    pcap_path = Path(args.pcap).resolve()

    if args.zeek_script:
        zeek_script = Path(args.zeek_script).resolve()
    else:
        zeek_script = (
            Path(__file__).resolve().parent.parent.parent
            / "capture-bodies.zeek"
        )

    try:
        if args.json:
            with contextlib.redirect_stdout(io.StringIO()):
                result = analyze_pcap(
                    pcap_path,
                    zeek_script,
                    args.burst_threshold,
                )

            print(json.dumps(result, indent=2, allow_nan=False))

        else:
            analyze_pcap(
                pcap_path,
                zeek_script,
                args.burst_threshold,
            )

    except Exception as error:
        print(f"\nANALYSIS FAILED: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
