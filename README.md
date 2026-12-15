# Akto PCAP Analyzer

### API Traffic Analysis, Performance Metrics & Security Inspection

## 1. Overview

The **Akto PCAP Analyzer** is a local application that processes packet capture files (`.pcap` and `.pcapng`) to extract HTTP transaction data, calculate API traffic and performance metrics, and identify selected security-related patterns.

It consists of three main components:

- **Frontend:** Accepts a PCAP upload and displays the analysis results.
- **Backend:** Uses Node.js and Express to handle the upload and invoke the analyzer.
- **Analysis engine:** Uses Python and Zeek to extract HTTP data, reconstruct request and response bodies, calculate metrics, and run security checks.

The analysis is divided into two categories:

| Component | Purpose |
|---|---|
| Traffic analytics | Describe API usage, request distribution, traffic volume, and observed latency. |
| Security analytics | Identify configured sensitive-data patterns and actors whose observed request rate exceeds a threshold. |

Both components operate on the same extracted HTTP transaction dataset.

The objective is to turn packet-level input into structured HTTP-level information that can be inspected through a browser-based dashboard.

---
## 2. Dashboard Preview

The application provides a browser-based interface for uploading PCAP files and inspecting the resulting traffic and security analysis.

### 2.1 PCAP Upload Interface

The landing page accepts `.pcap` and `.pcapng` files through a drag-and-drop interface or the file browser. The uploaded capture is processed locally by the analysis pipeline.

![PCAP Upload Interface](1.png)

### 2.2 Traffic Analytics Dashboard

The traffic dashboard presents the extracted HTTP metrics, including request throughput, latency statistics, HTTP method distribution, response status codes, endpoint distribution, and payload volume.

![Traffic Analytics Dashboard](2.png)

### 2.3 Security Analytics Dashboard

The security dashboard presents sensitive-data exposure findings, burst detection results, and request classification. It also exposes validation metrics for flagged transactions and reconstructed body chunks.

![Security Analytics Dashboard](3.png)

___
## 3. Problem Selection and Scope

I initially approached the problem from the perspective of **sensitive-data exposure**: inspecting API traffic to identify information that should not be transmitted or exposed through request and response bodies.

While exploring the broader API security problem, I looked into the **OWASP API Security Top 10**. This helped me understand that sensitive-data exposure is only one part of API security. API systems can also be affected by abuse patterns, excessive requests, broken authentication, improper resource handling, and other forms of unexpected behaviour.

I therefore expanded the scope beyond identifying sensitive values. My goal became to build a small analysis pipeline that could provide both traffic visibility and more than one security-oriented check.

The selected scope was:

1. Sensitive-data exposure detection.
2. Burst detection.
3. General API traffic and performance analytics.

SQL injection detection was also considered as an additional security check, but it was not completed within the available development time. It is documented under future work rather than presented as an implemented feature.

### Why PCAP analysis?

Akto's focus on API security made packet capture analysis relevant to the problem domain. A PCAP provides an opportunity to inspect observed network communication rather than relying exclusively on application-generated logs.

It also creates a useful engineering problem: the input is packet-level data, while the metrics and security checks require HTTP-level information.

The analyzer therefore needs to move through several stages:

1. Read the packet capture.
2. Identify and reconstruct HTTP-level communication.
3. Build transaction records.
4. Associate request and response body data with those records.
5. Calculate traffic metrics and run security checks.
6. Return structured results for the dashboard.

---

## 4. Processing Model: Packets vs. HTTP Transactions

A PCAP is a record of captured network packets. It is not a ready-made list of complete HTTP requests and responses.

HTTP communication is commonly carried over TCP. TCP provides a byte stream, meaning application messages are not guaranteed to align with packet boundaries.

For example:

- One HTTP request can span multiple TCP segments.
- Headers and body data can arrive in separate segments.
- A body can be delivered in multiple chunks.
- Multiple HTTP transactions can occur over the same TCP connection.

Consequently, treating each packet as one HTTP request would produce incorrect transaction counts and incomplete message bodies.

The analyzer needs protocol-aware processing to identify the HTTP messages carried by the underlying TCP streams.

This distinction influenced the choice of analysis tool.

---

## 5. Protocol Extraction: TShark to Zeek

### Initial exploration: TShark

I initially explored TShark for inspecting packet captures and extracting protocol fields.

TShark is useful for packet inspection and filtering. However, the implementation requirements increasingly centred on structured HTTP transactions, request and response metadata, and body inspection.

The analysis needed information such as:

- HTTP method and URI.
- Response status code.
- Request and response body lengths.
- Transaction timestamps.
- Request and response body contents.

The main requirement was therefore to work with reconstructed HTTP communication rather than manually derive every application-level record from individual packets.

### Why Zeek?

I moved to **Zeek** for protocol-aware analysis.

Zeek analyses network traffic and produces structured protocol logs. This allowed the Python analyzer to consume HTTP-level records rather than treating individual packets as independent application messages.

The implementation uses Zeek's HTTP logging together with a custom script, `capture-bodies.zeek`, to capture HTTP body data.

The relevant outputs are:

| Log | Role in the pipeline |
|---|---|
| `http.log` | HTTP transaction metadata, including connection UID, transaction depth, timestamps, method, URI, status, and body lengths. |
| `http_bodies.log` | Captured body chunks, including connection UID, timestamp, direction, length, and data. |
| `http_latency.log` | Latency records used by the traffic metrics pipeline. |

The logs are configured to use JSON output so that the Python analyzer can parse them programmatically.

Zeek handles protocol analysis and provides structured records. The application-specific work—combining those records, calculating metrics, and applying detections—is handled by the Python pipeline.

---

## 6. HTTP Transaction Construction and Body Reconstruction

### 6.1 Transaction identity

The analyzer identifies an HTTP transaction using:

`(uid, trans_depth)`

Here:

- `uid` identifies the underlying connection.
- `trans_depth` distinguishes transactions occurring over that connection.

This is important because one TCP connection can carry multiple HTTP transactions.

### 6.2 Body records

The custom body log provides body chunks with fields including:

- `uid`
- `ts`
- `is_orig`
- `length`
- `data`

The body records do not contain `trans_depth`. Therefore, the analyzer cannot directly join a body record to a transaction using the complete transaction key.

### 6.3 Timestamp-based association

To associate body chunks with transactions, the analyzer uses the connection UID and timestamps.

The processing sequence is:

1. Parse the HTTP records from `http.log`.
2. Build transaction records keyed by `(uid, trans_depth)`.
3. Group transactions by connection UID.
4. Sort the transactions for each connection by timestamp.
5. Parse the body records from `http_bodies.log`.
6. For each body record, find the latest transaction on the same connection whose timestamp is less than or equal to the body record timestamp.
7. Use `is_orig` to distinguish the originator direction from the responder direction.
8. Append the body chunk to the corresponding request or response body.

The timestamp lookup uses Python's `bisect_right` to locate the appropriate transaction in the sorted timestamp sequence.

The resulting body data is used by the security analysis to inspect request and response contents.

### 6.4 Reconstruction validation

The analyzer tracks body-mapping information, including:

- Total mapped body chunks.
- Request body chunks.
- Response body chunks.
- Unmatched or orphaned chunks.

These values help inspect whether the body-processing stage successfully associated the captured chunks with HTTP transactions.

### Limitation

This is a timestamp-based association strategy, not an explicit transaction identifier supplied by the body log.

It is suitable for the controlled, non-pipelined HTTP traffic used during development. It is not guaranteed to associate chunks correctly in every possible HTTP connection pattern.

For example, pipelined or overlapping transactions can make timestamp-only correlation ambiguous. A more robust implementation would need stronger transaction-level correlation.

---

## 7. Traffic Analytics

Traffic analytics are calculated from the HTTP transaction records extracted by Zeek.

### 7.1 Request overview

The analyzer calculates:

| Metric | Calculation or meaning |
|---|---|
| Total requests | Number of HTTP transactions observed. |
| Completed requests | Transactions with an observed HTTP response status. |
| Incomplete requests | Transactions without an observed response status. |
| Capture duration | Difference between the earliest and latest observed HTTP timestamps. |
| Requests per second | Total transactions divided by the observed duration. |

The throughput calculation is:

```text
requests_per_second = total_requests / observed_duration_seconds
```

This represents the average request rate across the observed capture interval. It is not a measurement of peak instantaneous throughput.

### 7.2 HTTP method distribution

The analyzer counts transactions by HTTP method and calculates each method's percentage of total requests.

The generated test traffic includes:

- `GET`
- `POST`
- `PUT`
- `PATCH`
- `DELETE`

The method distribution provides a breakdown of the API operations observed in the capture.

### 7.3 Endpoint distribution

Requests are grouped by endpoint.

Dynamic resource identifiers are normalised so that routes such as:

```text
/users/7
/users/12
/users/25
```

can be represented as:

```text
/users/:id
```

This prevents each resource ID from appearing as a separate endpoint in the dashboard.

The analyzer also calculates method-to-endpoint distributions, allowing the same route to be examined by HTTP method.

### 7.4 HTTP status distribution

The analyzer counts observed HTTP response status codes.

This provides a breakdown of the responses recorded in the capture and helps identify the frequency of different response classes and codes.

### 7.5 Latency statistics

Latency metrics are obtained from the Zeek latency records and summarised by the Python analysis pipeline.

The dashboard displays:

| Metric | Meaning |
|---|---|
| Average | Mean observed latency. |
| Minimum | Lowest observed latency. |
| Maximum | Highest observed latency. |
| p50 | 50th percentile, or median. |
| p90 | 90th percentile. |
| p95 | 95th percentile. |
| p99 | 99th percentile. |

Percentiles provide information that an average alone can hide.

For example, a low average latency does not necessarily mean that all requests are fast. A small number of slow requests can have a significant effect on p95 or p99 while having a much smaller effect on the average.

The analyzer also reports the number of latency records, allowing it to be compared with the number of HTTP transactions.

### 7.6 Traffic volume

The analyzer calculates:

- Request body bytes.
- Response body bytes.
- Total body bytes.

These values describe the observed HTTP payload volume represented by the extracted body-length fields.

They should not be interpreted as total network-layer traffic volume, which would also include protocol overhead and other captured traffic.

---

## 8. Security Analytics

The security pipeline currently implements two checks:

1. Sensitive-data exposure detection.
2. Burst detection.

These checks operate on the HTTP transactions and reconstructed bodies produced by the earlier processing stages.

### 8.1 Sensitive-data exposure

The analyzer scans reconstructed request and response bodies for configured synthetic sensitive-data patterns.

The current detection patterns cover:

- Synthetic email addresses.
- Synthetic phone numbers.
- SSN-like values.

The patterns are intentionally designed around the synthetic values used by the traffic generator. The analyzer does not attempt to classify every ordinary email address or phone number as sensitive.

This makes the test results more controlled and reduces false positives from normal test data.

The analysis tracks:

- Transactions containing sensitive-data matches.
- Request-body matches.
- Response-body matches.
- Counts for each configured data category.

The overall sensitive-data transaction count uses unique transaction identities. If a transaction contains a match in both its request and response, it is counted once in the overall total.

**Scope:** This is pattern-based detection against configured synthetic formats. It is not a general-purpose sensitive-data discovery engine and does not establish whether a real value belongs to an actual person.

### 8.2 Burst detection

Burst detection identifies actors whose observed request rate exceeds a configured threshold.

The generated requests include an `actor_id` query parameter. The analyzer extracts this value from the request URI and groups transactions by actor.

For each actor, the analyzer sorts the associated request timestamps and calculates an average rate over the observed interval.

The calculation is:

```text
rate = (request_count - 1) / (last_timestamp - first_timestamp)
```

The default threshold is:

```text
25 requests/second
```

An actor is flagged when its calculated rate exceeds this threshold.

The detection output includes the actor identifier, request count, elapsed interval, calculated rate, and threshold result.

#### Detection assumption and limitation

This is a deliberately basic rate check implemented to keep the detection within the project's scope.

It uses the time between an actor's first and last observed requests as the measurement interval. It does not analyse every smaller time window within that interval.

This creates an important limitation.

For example, an actor could send a request near the beginning of the capture, send a concentrated burst in the middle, and send another request near the end. Because the calculation divides the total request count by the entire first-to-last interval, the concentrated middle burst could be diluted by the longer observation window.

The actor might therefore appear to have a relatively low average rate and avoid being flagged.

In other words, this implementation detects a high average rate across the actor's observed interval; it does not reliably detect every short-lived burst.

A stronger implementation would use sliding or tumbling time windows and evaluate request rates within each window.

### 8.3 Classification and overlap validation

A transaction can match more than one security check.

For example, a request may contain a configured sensitive-data marker and also belong to an actor flagged by burst detection.

The analyzer therefore distinguishes between:

- Transactions identified by each individual detection.
- The union of all flagged transactions.
- The overlap between detection categories.

The classification uses set operations:

```text
flagged_union = sensitive_transactions ∪ burst_transactions

category_overlap = sensitive_transactions ∩ burst_transactions

valid_requests = total_requests - len(flagged_union)
```

This ensures that a transaction identified by both checks is counted once in the overall flagged total, while still appearing in both individual detection categories.

The dashboard exposes the classification and overlap information as part of its validation metrics.

---

## 9. Traffic Generation and Testing

The analyzer was tested using custom traffic generators rather than relying exclusively on arbitrary external PCAP files.

The generator scripts are:

```text
load-generator/
├── valid-traffic.js
├── invalid-traffic.js
└── aggregate-traffic.js
```

The purpose of these scripts is to create controlled API workloads with known characteristics. This makes it possible to generate a capture, analyse it, and compare the resulting metrics and detections with the scenario that was configured.

### 9.1 Valid traffic

`valid-traffic.js` generates ordinary API interactions.

The resulting requests provide a baseline for measuring:

- HTTP method distribution.
- Endpoint distribution.
- Response status distribution.
- Request and response body sizes.
- Observed latency.
- Overall request throughput.

### 9.2 Invalid traffic

`invalid-traffic.js` generates traffic intended to exercise the security checks.

This includes synthetic sensitive-data markers and actor identifiers that allow requests to be grouped for burst analysis.

Using synthetic values makes the test reproducible without introducing actual personal information into the capture.

### 9.3 Aggregate traffic generation

`aggregate-traffic.js` combines the generated traffic scenarios into a larger workload.

An example command used during testing is:

```bash
node load-generator/aggregate-traffic.js \
  --total 1000 \
  --invalid-percent 10
```

This configures a workload of 1,000 requests with a 10% invalid-traffic proportion.

### 9.4 Why generate traffic instead of testing with a few requests?

A small number of manually issued requests is not sufficient to exercise the full analysis pipeline meaningfully.

The generators make it possible to create a larger and more varied workload, including different methods, endpoints, request and response bodies, and actor activity.

This has two advantages:

1. **Metric validation:** A larger capture produces meaningful distributions and enough observations to calculate throughput, latency percentiles, body volume, and method counts.
2. **Detection validation:** Known synthetic markers and controlled actor behaviour provide test cases for checking whether the corresponding security rules identify the expected traffic.

The generator also makes repeated tests easier because the workload can be configured rather than manually recreated.

The configured invalid-traffic percentage describes the generator's intended input mix. It is not a guarantee that the analyzer will flag exactly the same percentage. The final classification depends on the detection rules, and the overall flagged count uses a union to avoid double-counting.

The resulting latency and throughput values are measurements of the test environment and capture. They should not be interpreted as production performance benchmarks.

---

## 10. Application Architecture

The implementation is split into a frontend, an Express backend, and a Python analysis engine.

### 10.1 Frontend

The frontend is implemented using HTML, CSS, and JavaScript.

The active frontend is located in:

```text
frontend/
├── index.html
├── app.js
└── styles.css
```

Its responsibilities include:

- Accepting a PCAP upload through the browser.
- Supporting drag-and-drop file input.
- Sending the file to the backend.
- Displaying analysis status and errors.
- Rendering traffic analytics.
- Rendering security analytics.
- Displaying the valid-versus-flagged request breakdown.

The dashboard uses green for valid traffic and red for flagged traffic. Its classification donut chart displays the valid and flagged proportions, with the corresponding counts shown when a segment is hovered over.

### 10.2 Backend

The backend uses Node.js and Express.

The main entry point is:

```text
api/server.js
```

The backend is responsible for:

1. Serving the frontend.
2. Accepting the uploaded capture.
3. Invoking the Python analyzer with the uploaded file.
4. Collecting the analyzer's JSON output.
5. Returning the result to the frontend.

The frontend is served from the project's `frontend` directory.

### 10.3 Analysis engine

The analysis engine is implemented in Python.

The main analyzer is:

```text
zeek-output-check/analytics/pcap_analyzer.py
```

The traffic metrics module is:

```text
zeek-output-check/analytics/metrics.py
```

The analysis engine is responsible for:

- Running Zeek against the supplied capture.
- Reading the generated JSON logs.
- Constructing HTTP transaction records.
- Associating body chunks with transactions.
- Reconstructing request and response bodies.
- Calculating traffic metrics.
- Detecting configured sensitive-data patterns.
- Calculating actor request rates for burst detection.
- Validating flagged-transaction counts.
- Producing structured JSON output.

### 10.4 Processing flow

```text
                  PCAP / PCAPNG
                        |
                        v
                 Browser Frontend
                        |
                        v
                  Express API
                        |
                        v
                Python Analyzer
                        |
                        v
                  Zeek Analysis
                        |
             +----------+----------+
             |                     |
             v                     v
          http.log           http_bodies.log
             |                     |
             v                     v
       Transaction             Body Chunk
        Construction          Association
             |                     |
             +----------+----------+
                        |
                        v
                HTTP Transaction Set
                        |
             +----------+----------+
             |                     |
             v                     v
       Traffic Metrics       Security Checks
                                   |
                         +---------+---------+
                         |                   |
                         v                   v
                  Sensitive-Data          Burst
                    Detection           Detection
                         |                   |
                         +---------+---------+
                                   |
                                   v
                        Classification Checks
                                   |
                                   v
                            JSON Response
                                   |
                                   v
                         Express API Response
                                   |
                                   v
                          Dashboard Rendering
```

Traffic analytics and security analytics use the same underlying HTTP transaction dataset. They are separate processing stages over the same extracted activity, not independent packet-capture passes.

### 10.5 Output structure

The analyzer returns a structured result containing the capture information and two main analytics sections:

```json
{
  "file": "...",
  "traffic_analytics": {
    "overview": {},
    "methods": {},
    "endpoints": {},
    "method_endpoints": {},
    "statuses": {},
    "traffic": {},
    "latency": {},
    "validation": {}
  },
  "security_analytics": {
    "overview": {},
    "sensitive_data": {},
    "burst_detection": {},
    "validation": {},
    "body_reconstruction": {}
  }
}
```

The frontend consumes this response to populate the dashboard.

---

## 11. Future Work

### 11.1 SQL Injection Detection

SQL injection detection was considered as an additional security check but was not implemented in the current version.

The initial approach considered matching SQL-related keywords such as `SELECT`, `UNION`, `INSERT`, `UPDATE`, and `DELETE` in request parameters.

However, individual SQL keywords are not reliable indicators of an attack. They can appear in legitimate search queries, application inputs, documentation, or other ordinary request data.

A better approach is to detect combinations of tokens and structures associated with known SQL injection techniques.

Potential patterns include:

- Boolean-based injection structures.
- Tautology-like expressions.
- Comment-based query manipulation.
- UNION-based injection structures.
- Suspicious combinations of quotes and operators.
- Time-based injection indicators.

A pattern match should increase the suspicion associated with a request, not automatically establish that an attack occurred.

A future implementation could:

1. Extract relevant query parameters and request-body fields.
2. Decode and normalise values where appropriate.
3. Apply a collection of known SQL injection patterns.
4. Record the matching pattern and affected input.
5. Assign a suspicion score or severity.
6. Test against legitimate traffic to identify false positives.

This would add another detection component to the existing security analytics pipeline.

Pattern matching alone would still be heuristic. A more robust detector would require contextual validation and potentially SQL-aware parsing or application-level query instrumentation.

### 11.2 Improved burst detection

The current burst detector calculates an average rate over the interval between an actor's first and last observed requests.

A sliding-window or fixed-window approach could detect concentrated bursts that are diluted by a longer observation interval.

### 11.3 Stronger body-to-transaction correlation

The current implementation uses timestamp-based association for body chunks.

Future work could improve correlation for pipelined or overlapping transactions and other connection patterns where timestamps alone are insufficient.

### 11.4 Additional security checks

Other possible extensions include:

- Request-rate analysis without requiring an explicit actor identifier.
- Repeated authentication-failure detection.
- Unusual HTTP method patterns.
- Request-size anomaly detection.
- Additional sensitive-data formats.
- Suspicious endpoint-access patterns.

### 11.5 Additional dashboard analysis

Potential dashboard extensions include:

- Request-rate timelines.
- Endpoint-level latency comparisons.
- Per-actor request-rate graphs.
- Detection severity breakdowns.
- Comparisons between multiple captures.
- Exportable analysis reports.

---

## 12. Limitations

The current implementation has the following limitations:

- **Protocol visibility:** Analysis depends on the HTTP information that Zeek can extract from the capture.
- **Encrypted traffic:** HTTPS application payloads generally cannot be inspected without suitable TLS decryption material.
- **Sensitive-data scope:** Detection targets configured synthetic patterns; it is not a general-purpose PII discovery engine.
- **Burst attribution:** Burst detection depends on an `actor_id` extracted from the request URI.
- **Burst calculation:** The current detector uses the actor's first-to-last request interval and can miss concentrated bursts within that interval.
- **Body correlation:** Timestamp-based body association is suited to the generated non-pipelined traffic and may be ambiguous for more complex connection patterns.
- **SQL injection:** SQL injection detection is planned future work and is not implemented in the current version.
- **Benchmark interpretation:** Generated traffic measurements describe the test environment and should not be treated as production capacity benchmarks.

---

## 13. Running the Application

The backend entry point is:

```bash
node api/server.js
```

Once the server is running, open:

```text
http://localhost:3000
```

The analyzer can also be invoked directly:

```bash
python3 zeek-output-check/analytics/pcap_analyzer.py \
  traffic-fresh.pcap \
  --json > combined-output.json
```

The analyzer supports a configurable burst threshold. The default is 25 requests per second.

For example, the aggregate traffic generator can be run with:

```bash
node load-generator/aggregate-traffic.js \
  --total 1000 \
  --invalid-percent 10
```

The application requires the relevant Node.js, Python, and Zeek dependencies to be installed. Refer to the project configuration and analyzer imports for the exact dependency setup.

---

## 14. Summary

The PCAP Analyzer processes captured network traffic into structured HTTP transactions and uses those transactions for both performance analysis and selected security checks.

The main engineering components are:

- Protocol-aware extraction using Zeek.
- HTTP transaction construction using connection and transaction identifiers.
- Timestamp-based association and reconstruction of body chunks.
- Traffic metrics covering request distribution, throughput, latency, and payload volume.
- Sensitive-data pattern detection on reconstructed bodies.
- Actor-based burst detection using an average request-rate threshold.
- Set-based classification to handle overlap between security detections.
- A browser dashboard served through an Express backend.

The implementation deliberately keeps the detection scope limited and makes its assumptions visible. The traffic generators provide repeatable workloads for testing the pipeline, while the dashboard brings the resulting traffic and security metrics together.

The result is a local PCAP analysis system that connects network protocol extraction, API observability, and basic security inspection in one processing pipeline.