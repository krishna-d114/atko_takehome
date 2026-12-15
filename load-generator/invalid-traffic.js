'use strict';

const http = require('node:http');
const https = require('node:https');
const { randomInt } = require('node:crypto');

const DEFAULT_BASE_URL = 'http://localhost:3000';
const DEFAULT_ACTOR_POOL_SIZE = 7;
const DEFAULT_MIN_BURST_USERS = 3;
const DEFAULT_MAX_BURST_USERS = 7;
const DEFAULT_MIN_BURST_REQUESTS = 20;
const DEFAULT_MAX_BURST_REQUESTS = 40;
const DEFAULT_MIN_SENSITIVE_REQUESTS = 10;
const DEFAULT_BURST_CONCURRENCY = 5;
const DEFAULT_SENSITIVE_CONCURRENCY = 5;
const DEFAULT_TIMEOUT_MS = 5000;

function assertIntegerInRange(name, value, min, max = Number.MAX_SAFE_INTEGER) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new TypeError(`${name} must be an integer between ${min} and ${max}. Received: ${value}`);
  }
}

function shuffle(items, randomIntFn = randomInt) {
  const result = [...items];

  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = randomIntFn(0, i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result;
}

/**
 * Creates a request allocation whose totals always add up to invalidBudget.
 * At least minBurstUsers actors send 20-40 requests each, while at least
 * minSensitiveRequests are reserved for the sensitive-data test endpoint.
 */
function createInvalidTrafficPlan({
  invalidBudget,
  actorPoolSize = DEFAULT_ACTOR_POOL_SIZE,
  minBurstUsers = DEFAULT_MIN_BURST_USERS,
  maxBurstUsers = DEFAULT_MAX_BURST_USERS,
  minBurstRequests = DEFAULT_MIN_BURST_REQUESTS,
  maxBurstRequests = DEFAULT_MAX_BURST_REQUESTS,
  minSensitiveRequests = DEFAULT_MIN_SENSITIVE_REQUESTS,
  randomIntFn = randomInt,
} = {}) {
  assertIntegerInRange('invalidBudget', invalidBudget, 1);
  assertIntegerInRange('actorPoolSize', actorPoolSize, 1, 100);
  assertIntegerInRange('minBurstUsers', minBurstUsers, 1, actorPoolSize);
  assertIntegerInRange('maxBurstUsers', maxBurstUsers, minBurstUsers, actorPoolSize);
  assertIntegerInRange('minBurstRequests', minBurstRequests, 1);
  assertIntegerInRange('maxBurstRequests', maxBurstRequests, minBurstRequests);
  assertIntegerInRange('minSensitiveRequests', minSensitiveRequests, 1);

  const maxUsersAllowedByBudget = Math.floor(
    (invalidBudget - minSensitiveRequests) / minBurstRequests,
  );

  const highestUserCount = Math.min(maxBurstUsers, maxUsersAllowedByBudget);

  if (highestUserCount < minBurstUsers) {
    const minimumRequired = minBurstUsers * minBurstRequests + minSensitiveRequests;

    throw new Error(
      `Invalid-request budget is too small for the requested experiment. ` +
      `Need at least ${minimumRequired} invalid requests ` +
      `(${minBurstUsers} users × ${minBurstRequests} burst requests, ` +
      `plus ${minSensitiveRequests} sensitive-data requests); received ${invalidBudget}.`,
    );
  }

  const actorPool = Array.from({ length: actorPoolSize }, (_, index) => {
    const actorNumber = String(index + 1).padStart(2, '0');

    return {
      actorId: `burst-user-${actorNumber}`,
      targetUserId: String(index + 1),
    };
  });

  const selectedUserCount = randomIntFn(minBurstUsers, highestUserCount + 1);
  const selectedActors = shuffle(actorPool, randomIntFn).slice(0, selectedUserCount);

  let remainingBudget = invalidBudget;

  const burstUsers = selectedActors.map((actor, index) => {
    const usersStillToAllocate = selectedUserCount - index - 1;

    const requestsThatMustBeReserved =
      usersStillToAllocate * minBurstRequests + minSensitiveRequests;

    const highestAllowedForThisUser = Math.min(
      maxBurstRequests,
      remainingBudget - requestsThatMustBeReserved,
    );

    const requestCount = randomIntFn(
      minBurstRequests,
      highestAllowedForThisUser + 1,
    );

    remainingBudget -= requestCount;

    return {
      ...actor,
      requests: requestCount,
    };
  });

  const burstRequests = burstUsers.reduce(
    (sum, actor) => sum + actor.requests,
    0,
  );

  const sensitiveRequests = remainingBudget;

  if (burstRequests + sensitiveRequests !== invalidBudget) {
    throw new Error(
      'Internal allocation error: invalid traffic allocation does not add up.',
    );
  }

  return {
    invalidBudget,
    actorPoolSize,
    selectedBurstUsers: burstUsers.length,
    burstRequests,
    sensitiveRequests,
    burstUsers,
  };
}

function makeSensitiveValue(type, sequence) {
  const numericId = 50000 + sequence;

  switch (type) {
    case 'email':
      return `synthetic.user.${numericId}@example.test`;

    case 'phone':
      // 202-555-0100 through 202-555-0199 are reserved fictional numbers.
      return `202-555-01${String(numericId % 100).padStart(2, '0')}`;

    case 'ssn':
      // 000 is not a valid SSN area number; this is deliberately synthetic.
      return `000-${String(numericId % 100).padStart(2, '0')}-${String(numericId % 10000).padStart(4, '0')}`;

    default:
      throw new TypeError(`Unsupported sensitive-data type: ${type}`);
  }
}

function createAgent(baseUrl, maxSockets) {
  const parsedBaseUrl = new URL(baseUrl);

  if (parsedBaseUrl.protocol === 'https:') {
    return new https.Agent({ keepAlive: true, maxSockets });
  }

  if (parsedBaseUrl.protocol === 'http:') {
    return new http.Agent({ keepAlive: true, maxSockets });
  }

  throw new Error(`Unsupported URL protocol: ${parsedBaseUrl.protocol}`);
}

function sendRequest({
  baseUrl,
  path,
  method,
  body,
  agent,
  timeoutMs,
}) {
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    let timeoutHandle;

    const finish = (result) => {
      if (settled) return;

      settled = true;

      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }

      resolve(result);
    };

    let targetUrl;

    try {
      targetUrl = new URL(path, baseUrl);
    } catch (error) {
      finish({
        kind: 'error',
        error: `Invalid request URL: ${error.message}`,
      });
      return;
    }

    const transport = targetUrl.protocol === 'https:' ? https : http;

    const headers = {
      Accept: 'application/json',
    };

    let requestBody;

    if (body !== undefined && body !== null) {
      requestBody = typeof body === 'string' ? body : JSON.stringify(body);

      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(requestBody);
    }

    let request;

    try {
      request = transport.request(
        targetUrl,
        {
          method,
          headers,
          agent,
        },
        (response) => {
          response.on('data', () => {});

          response.once('aborted', () => {
            finish({
              kind: 'error',
              error: 'Response was aborted before completion.',
            });
          });

          response.once('error', (error) => {
            finish({
              kind: 'error',
              error: error.message,
            });
          });

          response.once('end', () => {
            finish({
              kind: 'response',
              statusCode: response.statusCode || 0,
            });
          });
        },
      );
    } catch (error) {
      finish({
        kind: 'error',
        error: error.message,
      });
      return;
    }

    timeoutHandle = setTimeout(() => {
      timedOut = true;
      request.destroy(
        new Error(`Request timed out after ${timeoutMs} ms.`),
      );
    }, timeoutMs);

    request.once('error', (error) => {
      finish({
        kind: timedOut ? 'timeout' : 'error',
        error: error.message,
      });
    });

    request.end(requestBody);
  });
}

async function runRequestBatch({
  requested,
  concurrency,
  buildRequest,
  baseUrl,
  agent,
  timeoutMs,
}) {
  const statusCounts = {};
  const errorSamples = [];

  let nextIndex = 0;
  let completed = 0;
  let successfulResponses = 0;
  let transportErrors = 0;
  let timeouts = 0;

  const workerCount = Math.min(requested, concurrency);

  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const requestIndex = nextIndex;
      nextIndex += 1;

      if (requestIndex >= requested) {
        return;
      }

      const requestSpec = buildRequest(requestIndex);

      const result = await sendRequest({
        baseUrl,
        agent,
        timeoutMs,
        ...requestSpec,
      });

      if (result.kind === 'response') {
        completed += 1;

        const status = String(result.statusCode);
        statusCounts[status] = (statusCounts[status] || 0) + 1;

        if (result.statusCode >= 200 && result.statusCode < 300) {
          successfulResponses += 1;
        }
      } else if (result.kind === 'timeout') {
        timeouts += 1;

        if (errorSamples.length < 3) {
          errorSamples.push(result.error);
        }
      } else {
        transportErrors += 1;

        if (errorSamples.length < 3) {
          errorSamples.push(result.error);
        }
      }
    }
  });

  await Promise.all(workers);

  return {
    requested,
    completed,
    successfulResponses,
    transportErrors,
    timeouts,
    statusCounts,
    errorSamples,
  };
}

async function runSensitiveTraffic({
  amount,
  baseUrl = DEFAULT_BASE_URL,
  concurrency = DEFAULT_SENSITIVE_CONCURRENCY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  assertIntegerInRange('amount', amount, 0);
  assertIntegerInRange('concurrency', concurrency, 1);
  assertIntegerInRange('timeoutMs', timeoutMs, 1);

  const typeCounts = {
    email: 0,
    phone: 0,
    ssn: 0,
  };

  const types = ['email', 'phone', 'ssn'];
  const agent = createAgent(baseUrl, concurrency);

  try {
    const result = await runRequestBatch({
      requested: amount,
      concurrency,
      baseUrl,
      agent,
      timeoutMs,

      buildRequest: (index) => {
        const type = types[index % types.length];
        const sequence = index + 1;
        const value = makeSensitiveValue(type, sequence);

        typeCounts[type] += 1;

        const userId = String(50000 + sequence);

        return {
          method: 'POST',
          path: `/test/sensitive-data/${userId}`,

          body: {
            user_id: userId,
            sensitive_data: {
              type,
              value,
            },
          },
        };
      },
    });

    return {
      ...result,
      typeCounts,
    };
  } finally {
    agent.destroy();
  }
}

async function runBurstActor({
  actor,
  baseUrl = DEFAULT_BASE_URL,
  concurrency = DEFAULT_BURST_CONCURRENCY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  assertIntegerInRange('actor.requests', actor.requests, 1);
  assertIntegerInRange('concurrency', concurrency, 1);
  assertIntegerInRange('timeoutMs', timeoutMs, 1);

  const agent = createAgent(baseUrl, concurrency);

  const query = new URLSearchParams({
    actor_id: actor.actorId,
  });

  try {
    const result = await runRequestBatch({
      requested: actor.requests,
      concurrency,
      baseUrl,
      agent,
      timeoutMs,

      buildRequest: () => ({
        method: 'GET',
        path: `/users/${encodeURIComponent(actor.targetUserId)}?${query.toString()}`,
      }),
    });

    return {
      actorId: actor.actorId,
      targetUserId: actor.targetUserId,
      ...result,
    };
  } finally {
    agent.destroy();
  }
}

async function runInvalidTraffic({
  plan,
  invalidBudget,
  baseUrl = DEFAULT_BASE_URL,
  sensitiveConcurrency = DEFAULT_SENSITIVE_CONCURRENCY,
  burstConcurrency = DEFAULT_BURST_CONCURRENCY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  planOptions = {},
} = {}) {
  const resolvedPlan =
    plan || createInvalidTrafficPlan({ invalidBudget, ...planOptions });

  assertIntegerInRange('sensitiveConcurrency', sensitiveConcurrency, 1);
  assertIntegerInRange('burstConcurrency', burstConcurrency, 1);
  assertIntegerInRange('timeoutMs', timeoutMs, 1);

  const sensitivePromise = runSensitiveTraffic({
    amount: resolvedPlan.sensitiveRequests,
    baseUrl,
    concurrency: sensitiveConcurrency,
    timeoutMs,
  });

  const burstPromises = resolvedPlan.burstUsers.map((actor) =>
    runBurstActor({
      actor,
      baseUrl,
      concurrency: burstConcurrency,
      timeoutMs,
    }),
  );

  const [sensitive, ...burstUsers] = await Promise.all([
    sensitivePromise,
    ...burstPromises,
  ]);

  const burst = burstUsers.reduce(
    (totals, actor) => {
      totals.requested += actor.requested;
      totals.completed += actor.completed;
      totals.successfulResponses += actor.successfulResponses;
      totals.transportErrors += actor.transportErrors;
      totals.timeouts += actor.timeouts;

      for (const [status, count] of Object.entries(actor.statusCounts)) {
        totals.statusCounts[status] =
          (totals.statusCounts[status] || 0) + count;
      }

      return totals;
    },
    {
      requested: 0,
      completed: 0,
      successfulResponses: 0,
      transportErrors: 0,
      timeouts: 0,
      statusCounts: {},
    },
  );

  return {
    plan: resolvedPlan,

    sensitive,

    burst: {
      ...burst,
      users: burstUsers,
    },

    totals: {
      requested: sensitive.requested + burst.requested,
      completed: sensitive.completed + burst.completed,
      successfulResponses:
        sensitive.successfulResponses + burst.successfulResponses,
      transportErrors:
        sensitive.transportErrors + burst.transportErrors,
      timeouts:
        sensitive.timeouts + burst.timeouts,
    },
  };
}

module.exports = {
  createInvalidTrafficPlan,
  makeSensitiveValue,
  runSensitiveTraffic,
  runBurstActor,
  runInvalidTraffic,
};