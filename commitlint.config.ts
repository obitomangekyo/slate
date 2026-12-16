import type { UserConfig } from "@commitlint/types";

const config: UserConfig = {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-enum": [2, "always", ["web", "api", "auth", "shared", "slate", "deps", "ci", "repo"]],
    "scope-empty": [2, "never"],
  },
};

export default config;
