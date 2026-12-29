import type { EllamakaClient } from "@wopal/ellamaka-sdk/http"
import type { GitRunner } from "@wopal/wopalspace/space-assembly"

export declare function createSetupClient(
  home: string,
  space: string,
  git: GitRunner,
): { wopalSpace: EllamakaClient["wopalSpace"]; dispose: () => Promise<void> }
