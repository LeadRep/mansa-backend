type ContactRecord = Record<string, unknown>;

const asRecord = (value: unknown): ContactRecord | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as ContactRecord)
    : undefined;

const normalizeContactValue = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  const normalized = trimmed.toLowerCase();
  if (
    !normalized ||
    normalized === "na" ||
    normalized === "n/a" ||
    normalized === "email_not_unlocked@domain.com" ||
    normalized.includes("@domain.com")
  ) {
    return undefined;
  }
  return trimmed;
};

const extractContactString = (
  value: unknown,
  keys: string[]
): string | undefined => {
  const directValue = normalizeContactValue(value);
  if (directValue) return directValue;

  const record = asRecord(value);
  if (!record) return undefined;
  for (const key of keys) {
    const candidate = normalizeContactValue(record[key]);
    if (candidate) return candidate;
  }
  return undefined;
};

const firstContactFromArray = (
  value: unknown,
  keys: string[]
): string | undefined => {
  if (!Array.isArray(value)) return undefined;
  for (const item of value) {
    const candidate = extractContactString(item, keys);
    if (candidate) return candidate;
  }
  return undefined;
};

export const extractFullenrichContactValues = (value: unknown) => {
  const record = asRecord(value);
  const contactInfo =
    asRecord(record?.contact_info) ??
    asRecord(record?.contact) ??
    record;

  const email =
    extractContactString(contactInfo?.most_probable_work_email, ["email", "value"]) ??
    extractContactString(contactInfo?.most_probable_email, ["email", "value"]) ??
    firstContactFromArray(contactInfo?.work_emails, ["email", "value"]);
  const phone =
    extractContactString(contactInfo?.most_probable_phone, [
      "number",
      "phone_number",
      "value",
    ]) ??
    firstContactFromArray(contactInfo?.phones, [
      "number",
      "phone_number",
      "value",
    ]);

  return { email, phone };
};
