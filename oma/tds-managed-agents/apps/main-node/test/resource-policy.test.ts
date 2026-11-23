// Exercise the shared pure policy in the supported Node host's test suite.
// The repository-root test config targets Cloudflare, not this deployment.
import "../../../packages/authorization/src/resource-policy.test.js";
import "../../../packages/authorization/src/index.test.js";
import "../../../packages/files-store/src/service.test.js";
