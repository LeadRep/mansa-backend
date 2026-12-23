import { FULLENRICH_COMPANY_TYPES, FULLENRICH_FUNCTIONS } from "./fullenrichFilterValues";

export class FullenrichFilterValidationError extends Error {}

const readSelection = (value: unknown, name: string, allowed: readonly string[]): string[] => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || !allowed.includes(entry))) {
    throw new FullenrichFilterValidationError(`Invalid FullEnrich ${name} selection.`);
  }
  return [...new Set(value)];
};

export const getFullenrichSearchFilters = (
  icp: Record<string, unknown> | null | undefined,
  bp: Record<string, unknown> | null | undefined
) => {
  const companyTypes = readSelection(icp?.fullenrich_company_types, "company type", FULLENRICH_COMPANY_TYPES);
  const functions = readSelection(bp?.fullenrich_functions, "function", Object.keys(FULLENRICH_FUNCTIONS));
  const subfunctions = readSelection(
    bp?.fullenrich_subfunctions,
    "subfunction",
    Object.values(FULLENRICH_FUNCTIONS).flat()
  );
  const mode = bp?.fullenrich_filter_mode;
  if (mode !== undefined && mode !== "hierarchical") {
    throw new FullenrichFilterValidationError("Invalid FullEnrich filter mode.");
  }
  if (
    mode === "hierarchical" &&
    subfunctions.length > 0 &&
    (functions.length !== 1 ||
      subfunctions.some((value) => !FULLENRICH_FUNCTIONS[functions[0]].includes(value)))
  ) {
    throw new FullenrichFilterValidationError(
      "Subfunctions can only be selected within one FullEnrich function."
    );
  }
  return { companyTypes, functions, subfunctions, mode };
};
