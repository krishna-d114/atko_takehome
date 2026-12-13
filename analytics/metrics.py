
import json
import sys
from collections import Counter
from pathlib import Path
from math import ceil
from statistics import mean


def normalize_endpoint(uri):
    """
    Convert dynamic user IDs into route templates.
    /users/123 -> /users/:id
    """
    parts = uri.split("/")

    if len(parts) == 3 and parts[1] == "users" and parts[2].isdigit():
        return "/users/:id"

    return uri


def load_json_log(log_path):
    records = []

    with open(log_path, "r") as file:
        for line in file:
            if line.startswith("#") or not line.strip():
                continue

            records.append(json.loads(line))

    return records


def percentile(values, p):
    if not values:
        return 0

    ordered = sorted(values)
    index = max(0, ceil(p * len(ordered)) - 1)

    return ordered[index]


def calculate_latency_metrics(records):
    latencies = [r["latency_ms"] for r in records]

    if not latencies:
        return {
            "count": 0,
            "average_ms": 0,
            "min_ms": 0,
            "max_ms": 0,
            "p50_ms": 0,
            "p90_ms": 0,
            "p95_ms": 0,
            "p99_ms": 0
        }

    return {
        "count": len(latencies),
        "average_ms": round(mean(latencies), 3),
        "min_ms": round(min(latencies), 3),
        "max_ms": round(max(latencies), 3),
        "p50_ms": round(percentile(latencies, 0.50), 3),
        "p90_ms": round(percentile(latencies, 0.90), 3),
        "p95_ms": round(percentile(latencies, 0.95), 3),
        "p99_ms": round(percentile(latencies, 0.99), 3)
    }


def calculate_metrics(records):
    total = len(records)

    methods = Counter()
    endpoints = Counter()
    method_endpoints = Counter()
    statuses = Counter()

    request_bytes = 0
    response_bytes = 0
    completed = 0

    timestamps = []

    for record in records:
        method = record.get("method", "UNKNOWN")
        uri = record.get("uri", "/")
        endpoint = normalize_endpoint(uri)

        methods[method] += 1
        endpoints[endpoint] += 1
        method_endpoints[f"{method} {endpoint}"] += 1

        request_bytes += record.get("request_body_len", 0)
        response_bytes += record.get("response_body_len", 0)

        if "status_code" in record:
            completed += 1
            statuses[str(record["status_code"])] += 1

        if "ts" in record:
            timestamps.append(record["ts"])

    duration = (
        max(timestamps) - min(timestamps)
        if len(timestamps) > 1 else 0
    )

    return {
        "overview": {
            "total_requests": total,
            "completed_requests": completed,
            "incomplete_requests": total - completed,
            "observed_duration_seconds": round(duration, 4),
            "requests_per_second": round(total / duration, 2)
                if duration > 0 else 0
        },

        "methods": dict(methods),

        "endpoints": dict(endpoints),

        "method_endpoints": dict(method_endpoints),

        "statuses": dict(statuses),

        "traffic": {
            "request_body_bytes": request_bytes,
            "response_body_bytes": response_bytes,
            "total_body_bytes": request_bytes + response_bytes
        }
    }


if __name__ == "__main__":
    http_path = sys.argv[1] if len(sys.argv) > 1 else "http.log"
    latency_path = sys.argv[2] if len(sys.argv) > 2 else "http_latency.log"

    http_records = load_json_log(http_path)
    latency_records = load_json_log(latency_path)

    metrics = calculate_metrics(http_records)

    metrics["latency"] = calculate_latency_metrics(latency_records)

    metrics["validation"] = {
        "http_transactions": len(http_records),
        "latency_records": len(latency_records),
        "counts_match": len(http_records) == len(latency_records)
    }

    print(json.dumps(metrics, indent=4))
