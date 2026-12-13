
const autocannon = require("autocannon");

// ==========================================
// CONFIGURATION
// ==========================================

const BASE_URL = "http://localhost:3000";
const CONNECTIONS = 10;

// ==========================================
// RANDOM HELPERS
// ==========================================

function randomInteger(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomUserId() {
    return randomInteger(1, 10000);
}

// ==========================================
// SYNTHETIC SENSITIVE DATA
// ==========================================

// One type per user ID, giving approximately
// equal distribution across the three types.

function generateSensitiveValue(userId) {
    const type = userId % 3;

    if (type === 0) {
        return {
            type: "email",
            value: `synthetic.user.${userId}@example.test`
        };
    }

    if (type === 1) {
        return {
            type: "phone",
            value: `202-555-01${String(userId % 100).padStart(2, "0")}`
        };
    }

    return {
        type: "ssn",
        value: `000-${String(userId % 100).padStart(2, "0")}-${String(userId % 10000).padStart(4, "0")}`
    };
}

// ==========================================
// GENERIC AUTOCANNON RUNNER
// ==========================================

function runTraffic({
    amount,
    connections,
    setupRequest,
    onResponse,
    showProgress = true
}) {
    if (amount === 0) {
        return Promise.resolve({
            completed: 0,
            statusCounts: {},
            errors: 0,
            timeouts: 0
        });
    }

    const statusCounts = {};

    const trackedOnResponse = (status, body, context) => {
        statusCounts[status] = (statusCounts[status] || 0) + 1;

        if (onResponse) {
            onResponse(status, body, context);
        }
    };

    return new Promise((resolve, reject) => {
        const instance = autocannon({
            url: BASE_URL,
            connections,
            pipelining: 1,
            amount,

            requests: [
                {
                    method: "GET",
                    path: "/users",
                    setupRequest,
                    onResponse: trackedOnResponse
                }
            ]
        }, (error, result) => {
            if (error) {
                return reject(error);
            }

            resolve({
                completed: Object.values(statusCounts)
                    .reduce((sum, count) => sum + count, 0),
                statusCounts,
                errors: result.errors,
                timeouts: result.timeouts,
                autocannonResult: result
            });
        });

        if (showProgress) {
            autocannon.track(instance, {
                renderProgressBar: true,
                renderResultsTable: false
            });
        }
    });
}

// ==========================================
// GENERATOR 1: SENSITIVE DATA
// ==========================================

async function generateSensitiveTraffic({
    amount,
    connections = CONNECTIONS,
    showProgress = true
}) {
    let requestIndex = 0;

    const typeCounts = {
        email: 0,
        phone: 0,
        ssn: 0
    };

    const result = await runTraffic({
        amount,
        connections,
        showProgress,

        setupRequest(request, context) {
            const userId = randomUserId();
            const sensitive = generateSensitiveValue(userId);

            const scenario = {
                userId,
                sensitive
            };

            context.currentScenario = scenario;

            typeCounts[sensitive.type]++;

            request.method = "POST";
            request.path = `/test/sensitive-data/${userId}`;
            request.headers = {
                "content-type": "application/json"
            };

            request.body = JSON.stringify({
                user_id: userId,
                sensitive_data: sensitive
            });

            requestIndex++;

            return request;
        }
    });

    return {
        ...result,
        requested: amount,
        typeCounts
    };
}

// ==========================================
// GENERATOR 2: BURST TRAFFIC
// ==========================================

async function generateBurstTraffic({
    amount,
    connections = CONNECTIONS,
    showProgress = true
}) {
    // One synthetic actor produces this entire burst.
    const actorId = `burst-${randomInteger(100000, 999999)}`;

    const targetUserId = randomUserId();

    const result = await runTraffic({
        amount,
        connections,
        showProgress,

        setupRequest(request, context) {
            context.currentScenario = {
                actorId,
                targetUserId
            };

            request.method = "GET";

            request.path =
                `/users/${targetUserId}?actor_id=${encodeURIComponent(actorId)}`;

            request.headers = {};
            request.body = undefined;

            return request;
        }
    });

    return {
        ...result,
        requested: amount,
        actorId,
        targetUserId
    };
}

// ==========================================
// COMBINED INVALID GENERATOR
// ==========================================

async function runInvalidTraffic({
    sensitiveRequests,
    burstRequests,
    connections = CONNECTIONS,
    showProgress = true
}) {
    if (!Number.isInteger(sensitiveRequests) || sensitiveRequests < 0) {
        throw new Error("sensitiveRequests must be a non-negative integer.");
    }

    if (!Number.isInteger(burstRequests) || burstRequests < 0) {
        throw new Error("burstRequests must be a non-negative integer.");
    }

    console.log("\n======================================");
    console.log("       INVALID TRAFFIC GENERATOR");
    console.log("======================================");

    console.log(`Sensitive requests: ${sensitiveRequests}`);
    console.log(`Burst requests:     ${burstRequests}`);

    // Run both traffic types concurrently.
    const [sensitive, burst] = await Promise.all([
        generateSensitiveTraffic({
            amount: sensitiveRequests,
            connections,
            showProgress
        }),

        generateBurstTraffic({
            amount: burstRequests,
            connections,
            showProgress
        })
    ]);

    return {
        requested: sensitiveRequests + burstRequests,
        completed: sensitive.completed + burst.completed,
        sensitive,
        burst
    };
}

// ==========================================
// EXPORTS
// ==========================================

module.exports = {
    runInvalidTraffic,
    generateSensitiveTraffic,
    generateBurstTraffic,
    generateSensitiveValue
};
