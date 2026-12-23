const SENIORITY: Record<string, string> = {
  owner: "Owner",
  founder: "Founder",
  c_suite: "C-level",
  partner: "Partner",
  vp: "VP",
  head: "Head",
  director: "Director",
  manager: "Manager",
  senior: "Senior",
};

export const fullenrichSeniority = (value: string): string => SENIORITY[value] || value;
export const isFullenrichSeniority = (value: string): boolean =>
  Object.values(SENIORITY).includes(fullenrichSeniority(value));
