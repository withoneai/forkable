// What Remail never files by itself. Filed and Settings, Filing both show the same short list behind
// "What Remail never files" (components/NeverFiled.tsx), so the promise reads the same everywhere and matches
// what the engine does. The list and the long sentence it shortens are written once, next to the rules they
// describe (packages/core/src/api-types.ts, docs/CONTRACT.md).
export { NEVER_FILED, NEVER_FILED_ITEMS, NEVER_FILED_VIP } from "@remail/core/api-types";
