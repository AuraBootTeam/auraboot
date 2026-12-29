import { api, summarizeAndNotify } from './bridge.mjs';

const { AURA_API_URL, AURA_TEST_TENANT, AURA_TOKEN, RECEIVER_URL, RECEIVER_TOKEN } = process.env;
console.log(
  JSON.stringify(
    await summarizeAndNotify(api(AURA_API_URL, AURA_TEST_TENANT), AURA_TOKEN, RECEIVER_URL, RECEIVER_TOKEN),
  ),
);
