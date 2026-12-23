import { words as codeWords } from "../../lib/words";

/** A Stripe or billing code as words. */
export const words = (code: string): string => (code === "no_payment_required" ? "No payment needed" : codeWords(code));
