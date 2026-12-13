
const autocannon = require("autocannon");

// ==========================================
// CONFIGURATION
// ==========================================

const BASE_TOTAL_REQUESTS = 10000;
const BASE_VALID_REQUESTS = 9900;

const RANDOM_VARIATION_MIN = -10;
const RANDOM_VARIATION_MAX = 10;

const CONNECTIONS = 10;
const BASE_URL = "http://localhost:3000";

const METHOD_DISTRIBUTION = {
    GET: 65,
    POST: 15,
    PATCH: 10,
    PUT: 5,
    DELETE: 5
};

// ==========================================
// RANDOM HELPERS
// ==========================================

function randomInteger(min, max) {
    return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomUserId() {
    return randomInteger(1, 10000);
}

function randomName() {
    const names = [
        "Alice", "Bob", "Charlie", "David",
        "Emma", "Frank", "Grace", "Henry"
    ];

    return names[randomInteger(0, names.length - 1)];
}

// ==========================================
// ENDPOINT SCENARIOS
// ==========================================

const ENDPOINTS_BY_METHOD = {
    GET: [
        {
            name: "GET /users",
            path: "/users"
        },
        {
            name: "GET /users/:id",
            path: () => `/users/${randomUserId()}`
        }
    ],

    POST: [
        {
            name: "POST /users",
            path: "/users",
            body: () => ({
                name: randomName(),
                email: `${randomName().toLowerCase()}@example.test`,
                age: randomInteger(18, 60)
            })
        }
    ],

    PATCH: [
        {
            name: "PATCH /users/:id",
            path: () => `/users/${randomUserId()}`,
            body: () => ({
                age: randomInteger(18, 60)
            })
        }
    ],

    PUT: [
        {
            name: "PUT /users/:id",
            path: () => `/users/${randomUserId()}`,
            body: () => ({
                name: randomName(),
                email: `${randomName().toLowerCase()}@example.test`,
                age: randomInteger(18, 60)
            })
        }
    ],

    DELETE: [
        {
            name: "DELETE /users/:id",
            path: () => `/users/${randomUserId()}`
        }
    ]
};

// ==========================================
// VALIDATE METHOD DISTRIBUTION
// ==========================================

const distributionTotal = Object.values(METHOD_DISTRIBUTION)
    .reduce((sum, value) => sum + value, 0);

if (distributionTotal !== 100) {
    throw new Error("Method distribution must add up to 100.");
}

// ==========================================
// RANDOM METHOD SELECTION
// ==========================================

function chooseMethod() {
    const random = Math.random() * 100;

    let cumulative = 0;

    for (const [method, probability] of Object.entries(METHOD_DISTRIBUTION)) {
        cumulative += probability;

        if (random < cumulative) {
            return method;
        }
    }

    return "GET";
}

// ==========================================
// RANDOM ENDPOINT SELECTION
// ==========================================

function funcChooser() {
    const method = chooseMethod();
    const endpoints = ENDPOINTS_BY_METHOD[method];

    const endpoint = endpoints[
        randomInteger(0, endpoints.length - 1)
    ];

    return {
        method,
        name: endpoint.name,
        path: typeof endpoint.path === "function"
            ? endpoint.path()
            : endpoint.path,
        body: endpoint.body ? endpoint.body() : undefined
    };
}

// ==========================================
// GENERATOR
// ==========================================

function runValidTraffic({
    amount,
    connections = CONNECTIONS,
    baseUrl = BASE_URL,
    showProgress = true
} = {}) {
    if (!Number.isInteger(amount) || amount < 0) {
        throw new Error("Valid request amount must be a non-negative integer.");
    }

    if (amount === 0) {
        return Promise.resolve({
            completed: 0,
            methodCounts: {},
            endpointCounts: {},
            statusCounts: {},
            errors: 0,
            timeouts: 0
        });
    }

    const methodCounts = {
        GET: 0,
        POST: 0,
        PATCH: 0,
        PUT: 0,
        DELETE: 0
    };

    const endpointCounts = {};
    const statusCounts = {};

    function setupRequest(request, context) {
        const scenario = funcChooser();

        context.currentScenario = scenario;

        request.method = scenario.method;
        request.path = scenario.path;

        request.headers = scenario.body
            ? { "content-type": "application/json" }
            : {};

        request.body = scenario.body
            ? JSON.stringify(scenario.body)
            : undefined;

        return request;
    }

    function onResponse(status, body, context) {
        const scenario = context.currentScenario;

        if (!scenario) return;

        methodCounts[scenario.method]++;

        endpointCounts[scenario.name] =
            (endpointCounts[scenario.name] || 0) + 1;

        statusCounts[status] =
            (statusCounts[status] || 0) + 1;
    }

    return new Promise((resolve, reject) => {
        const instance = autocannon({
            url: baseUrl,
            connections,
            pipelining: 1,
            amount,

            requests: [
                {
                    method: "GET",
                    path: "/users",
                    setupRequest,
                    onResponse
                }
            ]
        }, (error, result) => {
            if (error) {
                return reject(error);
            }

            resolve({
                completed: Object.values(methodCounts)
                    .reduce((sum, count) => sum + count, 0),
                methodCounts,
                endpointCounts,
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
// STANDALONE EXECUTION
// ==========================================

async function main() {
    const k = randomInteger(
        RANDOM_VARIATION_MIN,
        RANDOM_VARIATION_MAX
    );

    const amount = BASE_VALID_REQUESTS + k;

    console.log("\n======================================");
    console.log("       VALID TRAFFIC GENERATOR");
    console.log("======================================");

    console.log(`Configured total:       ${BASE_TOTAL_REQUESTS}`);
    console.log(`Base valid requests:    ${BASE_VALID_REQUESTS}`);
    console.log(`Random variation (k):   ${k >= 0 ? "+" : ""}${k}`);
    console.log(`Actual valid requests:  ${amount}`);

    const result = await runValidTraffic({ amount });

    printResults(result);
}

function printResults(result) {
    console.log("\nMethod breakdown:");

    for (const [method, count] of Object.entries(result.methodCounts)) {
        const percentage = result.completed
            ? (count / result.completed) * 100
            : 0;

        console.log(
            `${method.padEnd(8)} ${count} (${percentage.toFixed(2)}%)`
        );
    }

    console.log("--------------------------------------");
    console.log(`Total: ${result.completed}`);

    console.log("\nEndpoint breakdown:");

    for (const [endpoint, count] of Object.entries(result.endpointCounts)) {
        console.log(`${endpoint}: ${count}`);
    }

    console.log("\nHTTP status breakdown:");

    for (const [status, count] of Object.entries(result.statusCounts)) {
        console.log(`${status}: ${count}`);
    }

    console.log("\nAutocannon summary:");
    console.log(`Errors:   ${result.errors}`);
    console.log(`Timeouts: ${result.timeouts}`);
}

if (require.main === module) {
    main().catch(console.error);
}

module.exports = {
    runValidTraffic,
    printResults
};
