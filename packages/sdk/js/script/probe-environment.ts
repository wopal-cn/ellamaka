import { delimiter, join } from "node:path"

/** Only the executable search path is inherited; all other values belong to the fixture. */
export function probeEnvironment(root: string, host: Pick<NodeJS.ProcessEnv, "PATH">): Record<string, string> {
  const home = join(root, "home")
  return {
    PATH: [join(root, "bin"), host.PATH].filter(Boolean).join(delimiter),
    HOME: home,
    WOPAL_HOME: home,
    GH_CONFIG_DIR: join(root, "gh-config"),
    PROBE_GH_LOG: join(root, "gh-calls.log"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_AUTHOR_NAME: "Consumer Probe",
    GIT_AUTHOR_EMAIL: "probe@example.invalid",
    GIT_COMMITTER_NAME: "Consumer Probe",
    GIT_COMMITTER_EMAIL: "probe@example.invalid",
    TMPDIR: join(root, "tmp"),
  }
}
