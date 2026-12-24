// Preloaded into every test process by bin/run-tests.mjs.
import { installNetworkGuard } from '../net/guard.ts';

installNetworkGuard('deny-all');
