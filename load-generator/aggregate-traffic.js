
const {
    runValidTraffic
} = require("./valid-traffic");

const {
    runInvalidTraffic
} = require("./invalid-traffic");

// ==========================================
// CONFIGURATION
// ==========================================

const DEFAULT_TOTAL_REQUESTS = 10000;
const DEFAULT_INVALID_PERCENT = 1;

const TOTAL_CONNECTIONS = 10;

const BASE_URL = "http://localhost:3000";

// ==========================================
// HELPERS
// ==========================================

function randomInteger(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function getArgument(name, defaultValue) {
    const index = process.argv.indexOf(name);

    if (index === -1 || index + 1 >= process.argv.length) {
        return defaultValue;
    }

    return process.argv[index + 1];
}

// ==========================================
// READ CLI ARGUMENTS
// ==========================================

const TOTAL_REQUESTS = Number(
    getArgument("--total", DEFAULT_TOTAL_REQUESTS)
);

const INVALID_PERCENT = Number(
    getArgument("--invalid-percent", DEFAULT_INVALID_PERCENT)
);

// ==========================================
// VALIDATE CONFIGURATION
// ==========================================

if (!Number.isInteger(TOTAL_REQUESTS) || TOTAL_REQUESTS < 1) {
    throw new Error("--total must be a positive integer.");
}

if (
    !Number.isFinite(INVALID_PERCENT) ||
    INVALID_PERCENT < 0 ||
    INVALID_PERCENT > 100
) {
    throw new Error("--invalid-percent must be between 0 and 100.");
}

if (TOTAL_CONNECTIONS < 3) {
    throw new Error("At least 3 total connections are required.");
}

// ==========================================
// CALCULATE REQUEST BUDGET
// ==========================================

const INVALID_REQUESTS = Math.round(
    TOTAL_REQUESTS * INVALID_PERCENT / 100
);

const VALID_REQUESTS = TOTAL_REQUESTS - INVALID_REQUESTS;

// ==========================================
// SPLIT INVALID TRAFFIC
// ==========================================

// For the default 100 invalid requests:
// burst = random 50–75
// sensitive = remaining 25–50

let BURST_REQUESTS;

if (INVALID_REQUESTS >= 51) {
    BURST_REQUESTS = randomInteger(
        50,
        Math.min(75, INVALID_REQUESTS - 1)
    );
} else {
    BURST_REQUESTS = Math.floor(INVALID_REQUESTS / 2);
}

const SENSITIVE_REQUESTS =
    INVALID_REQUESTS - BURST_REQUESTS;

// ==========================================
// CONNECTION ALLOCATION
// ==========================================

// 8 valid + 1 sensitive + 1 burst = 10 total.

const VALID_CONNECTIONS = TOTAL_CONNECTIONS - 2;
const INVALID_CONNECTIONS = 1;

// ==========================================
// DISPLAY PLAN
// ==========================================

async function main() {
    console.log("\n======================================");
    console.log("          TRAFFIC AGGREGATOR");
    console.log("======================================");

    console.log(`Total requested:          ${TOTAL_REQUESTS}`);
    console.log(`Invalid percentage:       ${INVALID_PERCENT}%`);

    console.log("\nRequest allocation:");

    console.log(`Valid requests:           ${VALID_REQUESTS}`);
    console.log(`Sensitive-data requests:  ${SENSITIVE_REQUESTS}`);
    console.log(`Burst requests:           ${BURST_REQUESTS}`);

    console.log("--------------------------------------");
    console.log(`Total invalid:            ${INVALID_REQUESTS}`);

    console.log(
        `Allocation total:         ${
            VALID_REQUESTS +
            SENSITIVE_REQUESTS +
            BURST_REQUESTS
        }`
    );

    console.log("\nConnection allocation:");

    console.log(`Valid connections:        ${VALID_CONNECTIONS}`);
    console.log(`Sensitive connections:    ${INVALID_CONNECTIONS}`);
    console.log(`Burst connections:        ${INVALID_CONNECTIONS}`);
    console.log(`Total connections:        ${TOTAL_CONNECTIONS}`);

    console.log("\nStarting all traffic generators...\n");

    // ======================================
    // RUN ALL TRAFFIC CONCURRENTLY
    // ======================================

    const [validResult, invalidResult] = await Promise.all([
        runValidTraffic({
            amount: VALID_REQUESTS,
            connections: VALID_CONNECTIONS,
            baseUrl: BASE_URL
        }),

        runInvalidTraffic({
            sensitiveRequests: SENSITIVE_REQUESTS,
            burstRequests: BURST_REQUESTS,
            connections: INVALID_CONNECTIONS
        })
    ]);

    // ======================================
    // FINAL SUMMARY
    // ======================================

    const validCompleted = validResult.completed;

    const sensitiveCompleted =
        invalidResult.sensitive.completed;

    const burstCompleted =
        invalidResult.burst.completed;

    const totalCompleted =
        validCompleted +
        sensitiveCompleted +
        burstCompleted;

    console.log("\n======================================");
    console.log("          AGGREGATOR RESULTS");
    console.log("======================================");

    console.log("\nRequested:");

    console.log(`Valid:             ${VALID_REQUESTS}`);
    console.log(`Sensitive:         ${SENSITIVE_REQUESTS}`);
    console.log(`Burst:             ${BURST_REQUESTS}`);
    console.log(`Total:             ${TOTAL_REQUESTS}`);

    console.log("\nCompleted HTTP responses:");

    console.log(`Valid:             ${validCompleted}`);
    console.log(`Sensitive:         ${sensitiveCompleted}`);
    console.log(`Burst:             ${burstCompleted}`);
    console.log(`Total:             ${totalCompleted}`);

    console.log("\nSensitive data distribution:");

    for (const [type, count] of Object.entries(
        invalidResult.sensitive.typeCounts
    )) {
        console.log(`${type.padEnd(10)} ${count}`);
    }

    console.log("\nBurst actor:");

    console.log(`Actor ID:          ${invalidResult.burst.actorId || "None"}`);
    console.log(`Target user ID:    ${invalidResult.burst.targetUserId || "None"}`);

    console.log("\nTransport errors:");

    console.log(
        validResult.errors +
        invalidResult.sensitive.errors +
        invalidResult.burst.errors
    );

    console.log("\nTimeouts:");

    console.log(
        validResult.timeouts +
        invalidResult.sensitive.timeouts +
        invalidResult.burst.timeouts
    );

    console.log("\nCount validation:");

    console.log(
        totalCompleted === TOTAL_REQUESTS
            ? "All requested HTTP responses received."
            : "WARNING: Completed response count differs from requested count."
    );

    console.log("\n======================================");
}

main().catch(error => {
    console.error("\nTraffic aggregation failed:", error);
    process.exitCode = 1;
});
