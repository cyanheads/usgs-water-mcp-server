/**
 * @fileoverview Isolate unit tests from the developer's USGS configuration.
 * @module tests/setup
 */
import { parseConfig } from '@cyanheads/mcp-ts-core/config';

// Consume the framework's one-time .env load before a test unsets a variable.
// Otherwise the first parseEnvConfig() restores local values over the unset stub.
parseConfig();
delete process.env.USGS_API_KEY;
delete process.env.USGS_USER_AGENT;
delete process.env.USGS_REQUEST_TIMEOUT_MS;
delete process.env.WATER_DATAFRAME_DROP_ENABLED;
