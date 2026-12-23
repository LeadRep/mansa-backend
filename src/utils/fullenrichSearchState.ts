import { FullenrichSearchState } from "../models/CustomerPref";

export const newFullenrichSearchState = (
  icp: JSON,
  bp: JSON,
  cycleId: string | null
): FullenrichSearchState => ({
  icp,
  bp,
  cursor: null,
  exhausted: false,
  cycleId,
});
