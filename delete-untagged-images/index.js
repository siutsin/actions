import { cleanup } from './cleanup.js';

await cleanup(process.env.INPUT_PACKAGES, process.env.INPUT_DELETE);
