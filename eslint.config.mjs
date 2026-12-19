import tseslint from "typescript-eslint";

// Shared flat config. TypeScript is linted here as well as typechecked so
// floating promises and unused locals cannot be hidden behind a successful build.
export default [
  { ignores: ["node_modules/**", "dist/**", "coverage/**"] },
  ...tseslint.configs.recommendedTypeChecked.map((config) => ({
    ...config,
    files: ["**/*.ts"],
    languageOptions: {
      ...config.languageOptions,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  })),
  {
    files: ["**/*.mjs", "**/*.js", "**/*.cjs"],
    languageOptions: { ecmaVersion: 2022, sourceType: "module" },
    rules: { "no-unused-vars": "error", "no-console": "off" },
  }
];
