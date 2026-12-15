
'use strict';

const { randomInt } = require('node:crypto');

const { runValidTraffic } = require('./valid-traffic');

const {
  createInvalidTrafficPlan,
  runInvalidTraffic,
} = require('./invalid-traffic');

const DEFAULTS = {
  total: 10000,
  invalidPercent: 1,
  baseUrl: process.env.BASE_URL || 'http://localhost:3000',
  validConnections: 8,
  burstConcurrency: 5,
  sensitiveConcurrency: 5,
  timeoutMs: 5000,
  actorPoolSize: 7,
  minBurstUsers: 3,
  maxBurstUsers: 7,
  minBurstRequests: 20,
  maxBurstRequests: 40,
  minSensitiveRequests: 10,
};

function parseIntegerFlag(flag, value) {
  const parsed = Number(value);

  if (!Number.isInteger(parsed)) {
    throw new Error(
      `${flag} must be an integer. Received: ${value}`,
    );
  }

  return parsed;
}

function parseArgs(argv) {
  const options = { ...DEFAULTS };

  const flagMap = {
    '--total': 'total',
    '--invalid-percent': 'invalidPercent',
    '--base-url': 'baseUrl',
    '--valid-connections': 'validConnections',
    '--burst-concurrency': 'burstConcurrency',
    '--sensitive-concurrency': 'sensitiveConcurrency',
    '--timeout-ms': 'timeoutMs',
    '--actor-pool-size': 'actorPoolSize',
    '--min-burst-users': 'minBurstUsers',
    '--max-burst-users': 'maxBurstUsers',
    '--burst-min': 'minBurstRequests',
    '--burst-max': 'maxBurstRequests',
    '--min-sensitive-requests': 'minSensitiveRequests',
  };

  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];

    if (flag === '--help' || flag === '-h') {
      options.help = true;
      continue;
    }

    const optionName = flagMap[flag];

    if (!optionName) {
      throw new Error(
        `Unknown option: ${flag}. Use --help to see supported options.`,
      );
    }

    const value = argv[index + 1];

    if (value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${flag}.`);
    }

    index += 1;

    if (optionName === 'baseUrl') {
      options.baseUrl = value;
    } else {
      options[optionName] = parseIntegerFlag(flag, value);
    }
  }

  return options;
}

function printHelp() {
  console.log(`
Usage:
  node load-generator/aggregate-traffic.js [options]

Options:
  --total N                    Total requests (default: ${DEFAULTS.total})
  --invalid-percent N          Base invalid percentage (default: ${DEFAULTS.invalidPercent})
  --base-url URL               API base URL (default: ${DEFAULTS.baseUrl})
  --valid-connections N        Connections used by valid generator (default: ${DEFAULTS.validConnections})
  --actor-pool-size N          Number of possible burst actors (default: ${DEFAULTS.actorPoolSize})
  --min-burst-users N          Minimum selected burst actors (default: ${DEFAULTS.minBurstUsers})
  --max-burst-users N          Maximum selected burst actors (default: ${DEFAULTS.maxBurstUsers})
  --burst-min N                Minimum requests per selected actor (default: ${DEFAULTS.minBurstRequests})
  --burst-max N                Maximum requests per selected actor (default: ${DEFAULTS.maxBurstRequests})
  --min-sensitive-requests N   Minimum sensitive-data requests (default: ${DEFAULTS.minSensitiveRequests})
  --burst-concurrency N        Concurrent requests per burst actor (default: ${DEFAULTS.burstConcurrency})
  --sensitive-concurrency N    Concurrent sensitive-data requests (default: ${DEFAULTS.sensitiveConcurrency})
  --timeout-ms N               Per-request timeout in milliseconds (default: ${DEFAULTS.timeoutMs})
  -h, --help                   Show this help

Example:
  node load-generator/aggregate-traffic.js --total 1000 --invalid-percent 10
`);
}

function sumObjectValues(value) {
  if (!value || typeof value !== 'object') {
    return 0;
  }

  return Object.values(value).reduce((sum, item) => {
    return sum + (
      Number.isFinite(Number(item)) ? Number(item) : 0
    );
  }, 0);
}

function readNumericResult(
  result,
  candidateNames,
  fallback = undefined,
) {
  for (const name of candidateNames) {
    const value = result && result[name];

    if (Number.isFinite(value)) {
      return value;
    }
  }

  return fallback;
}

function normalizeValidResult(result, requested) {
  if (!result || typeof result !== 'object') {
    throw new Error(
      'The valid traffic generator did not return a result object.',
    );
  }

  let completed = readNumericResult(
    result,
    [
      'completed',
      'completedResponses',
      'responsesReceived',
      'totalCompleted',
    ],
  );

  if (completed === undefined) {
    completed = sumObjectValues(
      result.statusCounts || result.responses,
    );
  }

  if (!Number.isFinite(completed)) {
    throw new Error(
      'Could not read the completed-response count from valid-traffic.js.',
    );
  }

  const statusCounts =
    result.statusCounts || result.responses || {};

  const successfulFromStatuses = Object.entries(
    statusCounts,
  ).reduce((sum, [status, count]) => {
    const statusCode = Number(status);

    return sum + (
      statusCode >= 200 && statusCode < 300
        ? Number(count) || 0
        : 0
    );
  }, 0);

  return {
    requested,
    completed,

    successfulResponses: readNumericResult(
      result,
      ['successfulResponses', 'successResponses'],
      successfulFromStatuses,
    ),

    transportErrors: readNumericResult(
      result,
      ['transportErrors', 'errors'],
      0,
    ),

    timeouts: readNumericResult(
      result,
      ['timeouts'],
      0,
    ),

    statusCounts,
  };
}

function printHeader(title) {
  console.log('\n======================================');
  console.log(`          ${title}`);
  console.log('======================================');
}

function printPlan(
  total,
  baseInvalidBudget,
  invalidBudget,
  baseValidAmount,
  validAmount,
  validVariation,
  plan,
  options,
) {
  printHeader('TRAFFIC AGGREGATOR');

  console.log(`Total requested:          ${total}`);
  console.log(`Base invalid percentage:  ${options.invalidPercent}%`);

  console.log('\nRequest allocation:');

  console.log(`Base valid requests:      ${baseValidAmount}`);

  console.log(
    `Valid traffic variation:  ${
      validVariation >= 0 ? '+' : ''
    }${validVariation}`,
  );

  console.log(`Valid requests:           ${validAmount}`);

  console.log(`Base invalid requests:    ${baseInvalidBudget}`);

  const invalidVariation = invalidBudget - baseInvalidBudget;

  console.log(
    `Invalid budget adjustment: ${
      invalidVariation >= 0 ? '+' : ''
    }${invalidVariation}`,
  );

  console.log(`Burst requests:           ${plan.burstRequests}`);
  console.log(`Sensitive-data requests:  ${plan.sensitiveRequests}`);
  console.log(`Actual invalid requests:  ${invalidBudget}`);

  console.log(
    `Actual total allocation:  ${validAmount + invalidBudget}`,
  );

  console.log('\nBurst actors selected:');

  for (const actor of plan.burstUsers) {
    console.log(
      `  ${actor.actorId.padEnd(16)} ` +
      `${String(actor.requests).padStart(2)} requests`,
    );
  }

  console.log(`\nActor pool size:         ${plan.actorPoolSize}`);
  console.log(`Burst concurrency/user: ${options.burstConcurrency}`);
  console.log(`Sensitive concurrency:  ${options.sensitiveConcurrency}`);
  console.log(`Valid connections:       ${options.validConnections}`);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  if (options.help) {
    printHelp();
    return;
  }

  if (!Number.isInteger(options.total) || options.total < 1) {
    throw new Error('--total must be at least 1.');
  }

  if (
    !Number.isInteger(options.invalidPercent) ||
    options.invalidPercent < 1 ||
    options.invalidPercent > 100
  ) {
    throw new Error(
      '--invalid-percent must be between 1 and 100.',
    );
  }

  if (
    !Number.isInteger(options.validConnections) ||
    options.validConnections < 1
  ) {
    throw new Error('--valid-connections must be at least 1.');
  }

  if (
    !Number.isInteger(options.burstConcurrency) ||
    options.burstConcurrency < 1
  ) {
    throw new Error('--burst-concurrency must be at least 1.');
  }

  if (
    !Number.isInteger(options.sensitiveConcurrency) ||
    options.sensitiveConcurrency < 1
  ) {
    throw new Error('--sensitive-concurrency must be at least 1.');
  }

  if (
    !Number.isInteger(options.timeoutMs) ||
    options.timeoutMs < 1
  ) {
    throw new Error('--timeout-ms must be at least 1.');
  }

  const parsedBaseUrl = new URL(options.baseUrl);

  if (!['http:', 'https:'].includes(parsedBaseUrl.protocol)) {
    throw new Error(
      '--base-url must start with http:// or https://.',
    );
  }

  // Step 1: Calculate the original baseline allocation.
  const baseInvalidBudget = Math.round(
    (options.total * options.invalidPercent) / 100,
  );

  const baseValidAmount = options.total - baseInvalidBudget;

  // Step 2: Randomize valid traffic between -10 and +10.
  const variationLimit = Math.min(10, baseValidAmount);

  const validVariation = variationLimit === 0
    ? 0
    : randomInt(-variationLimit, variationLimit + 1);

  const validAmount = baseValidAmount + validVariation;

  // Step 3: Recalculate invalid traffic to preserve the total.
  const invalidBudget = options.total - validAmount;

  // Step 4: Generate the invalid traffic allocation.
  const plan = createInvalidTrafficPlan({
    invalidBudget,
    actorPoolSize: options.actorPoolSize,
    minBurstUsers: options.minBurstUsers,
    maxBurstUsers: options.maxBurstUsers,
    minBurstRequests: options.minBurstRequests,
    maxBurstRequests: options.maxBurstRequests,
    minSensitiveRequests: options.minSensitiveRequests,
  });

  // Step 5: Verify allocation before sending traffic.
  const allocationTotal = validAmount + invalidBudget;

  if (allocationTotal !== options.total) {
    throw new Error(
      `Allocation mismatch: expected ${options.total}, got ${allocationTotal}.`,
    );
  }

  printPlan(
    options.total,
    baseInvalidBudget,
    invalidBudget,
    baseValidAmount,
    validAmount,
    validVariation,
    plan,
    options,
  );

  printHeader('STARTING TRAFFIC GENERATORS');

  const validPromise = validAmount === 0
    ? Promise.resolve({
        requested: 0,
        completed: 0,
        transportErrors: 0,
        timeouts: 0,
        statusCounts: {},
      })
    : runValidTraffic({
        amount: validAmount,
        connections: options.validConnections,
        baseUrl: options.baseUrl,
        showProgress: true,
      }).then((result) => {
        return normalizeValidResult(result, validAmount);
      });

  const invalidPromise = runInvalidTraffic({
    plan,
    baseUrl: options.baseUrl,
    sensitiveConcurrency: options.sensitiveConcurrency,
    burstConcurrency: options.burstConcurrency,
    timeoutMs: options.timeoutMs,
  });

  const [valid, invalid] = await Promise.all([
    validPromise,
    invalidPromise,
  ]);

  const totalCompleted =
    valid.completed + invalid.totals.completed;

  const totalErrors =
    valid.transportErrors + invalid.totals.transportErrors;

  const totalTimeouts =
    valid.timeouts + invalid.totals.timeouts;

  const requestedTotal =
    valid.requested + invalid.plan.invalidBudget;

  printHeader('AGGREGATOR RESULTS');

  console.log('\nRequested:');

  console.log(`Valid:             ${valid.requested}`);
  console.log(`Burst:             ${invalid.burst.requested}`);
  console.log(`Sensitive:         ${invalid.sensitive.requested}`);
  console.log(`Total:             ${requestedTotal}`);

  console.log('\nCompleted HTTP responses:');

  console.log(`Valid:             ${valid.completed}`);
  console.log(`Burst:             ${invalid.burst.completed}`);
  console.log(`Sensitive:         ${invalid.sensitive.completed}`);
  console.log(`Total:             ${totalCompleted}`);

  console.log(
    `Successful 2xx:    ${
      valid.successfulResponses +
      invalid.totals.successfulResponses
    }`,
  );

  console.log('\nSensitive-data type distribution:');

  for (const [type, count] of Object.entries(
    invalid.sensitive.typeCounts,
  )) {
    console.log(`${type.padEnd(10)} ${count}`);
  }

  console.log('\nBurst actors:');

  for (const actor of invalid.burst.users) {
    console.log(
      `${actor.actorId.padEnd(16)} ` +
      `requested=${String(actor.requested).padStart(2)} ` +
      `responses=${String(actor.completed).padStart(2)} ` +
      `target_user=${actor.targetUserId}`,
    );
  }

  console.log(
    `\nDistinct burst actors: ${invalid.burst.users.length}`,
  );

  console.log('\nStatus codes:');

  console.log(
    `Valid:             ${JSON.stringify(valid.statusCounts)}`,
  );

  console.log(
    `Burst:             ${JSON.stringify(invalid.burst.statusCounts)}`,
  );

  console.log(
    `Sensitive:         ${JSON.stringify(invalid.sensitive.statusCounts)}`,
  );

  console.log('\nTransport errors:');
  console.log(totalErrors);

  console.log('Timeouts:');
  console.log(totalTimeouts);

  console.log('\nCount validation:');

  if (
    totalCompleted === requestedTotal &&
    totalErrors === 0 &&
    totalTimeouts === 0
  ) {
    console.log('All requested HTTP responses received.');
  } else {
    console.log(
      'WARNING: Response totals do not match requested totals.',
    );

    console.log(`Expected responses: ${requestedTotal}`);
    console.log(`Received responses: ${totalCompleted}`);

    if (totalErrors > 0 || totalTimeouts > 0) {
      console.log(
        'Inspect transport errors/timeouts before analyzing the PCAP.',
      );
    }

    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error('\nTRAFFIC GENERATION FAILED');
  console.error(error.stack || error.message || error);
  process.exitCode = 1;
});
