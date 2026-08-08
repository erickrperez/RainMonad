const MCC_LABELS: Record<number, string> = {
  5812: "Eating Places",
  5814: "Fast Food",
  5732: "Electronics Stores",
  5311: "Department Stores",
};

export function mccLabel(mcc: number): string {
  if (mcc === 0) return "N/A";
  return MCC_LABELS[mcc] ?? `MCC ${mcc}`;
}

export function allowedMccsLabel(allowedMccs: number[]): string {
  if (allowedMccs.length === 0) return "unrestricted";
  return allowedMccs.map((m) => `${m} (${mccLabel(m)})`).join(", ");
}
