
# Capture HTTP request and response body chunks.

redef enum Log::ID += { HTTP_BODIES_LOG };

type BodyChunk: record {
    ts: time &log;
    uid: string &log;
    is_orig: bool &log;
    length: count &log;
    data: string &log;
};

event zeek_init()
{
    Log::create_stream(HTTP_BODIES_LOG, [
        $columns=BodyChunk,
        $path="http_bodies"
    ]);
}

event http_entity_data(
    c: connection,
    is_orig: bool,
    length: count,
    data: string
)
{
    Log::write(HTTP_BODIES_LOG, [
        $ts=network_time(),
        $uid=c$uid,
        $is_orig=is_orig,
        $length=length,
        $data=data
    ]);
}


# ------------------------------------------
# HTTP REQUEST / RESPONSE LATENCY
# ------------------------------------------

redef enum Log::ID += { HTTP_LATENCY_LOG };

type LatencyRecord: record {
    ts: time &log;
    uid: string &log;
    transaction_index: count &log;
    method: string &log;
    uri: string &log;
    status_code: count &log;
    request_ts: time &log;
    latency_ms: double &log;
};

# Track transaction order independently for each connection.
global request_index: table[string] of count &default=0;
global response_index: table[string] of count &default=0;

# Store request information until its response arrives.
global request_times: table[string, count] of time;
global request_methods: table[string, count] of string;
global request_uris: table[string, count] of string;

event zeek_init()
{
    Log::create_stream(HTTP_LATENCY_LOG, [
        $columns=LatencyRecord,
        $path="http_latency"
    ]);
}

event http_request(
    c: connection,
    method: string,
    original_URI: string,
    unescaped_URI: string,
    version: string
)
{
    request_index[c$uid] += 1;

    local idx = request_index[c$uid];

    request_times[c$uid, idx] = network_time();
    request_methods[c$uid, idx] = method;
    request_uris[c$uid, idx] = original_URI;
}

event http_reply(
    c: connection,
    version: string,
    code: count,
    reason: string
)
{
    # Ignore informational responses such as 100 Continue.
    # They are not the final response to the request.
    if ( code >= 100 && code < 200 && code != 101 )
        return;

    response_index[c$uid] += 1;

    local idx = response_index[c$uid];
    local key_exists = [c$uid, idx] in request_times;

    if ( ! key_exists )
        return;

    local response_ts = network_time();
    local request_ts = request_times[c$uid, idx];

    local latency_ms: double =
        (response_ts - request_ts) / 1msec;

    Log::write(HTTP_LATENCY_LOG, [
        $ts=response_ts,
        $uid=c$uid,
        $transaction_index=idx,
        $method=request_methods[c$uid, idx],
        $uri=request_uris[c$uid, idx],
        $status_code=code,
        $request_ts=request_ts,
        $latency_ms=latency_ms
    ]);

    # Clean up this completed transaction.
    delete request_times[c$uid, idx];
    delete request_methods[c$uid, idx];
    delete request_uris[c$uid, idx];
}
