import { toaster } from "@narriflow/ui/components/toaster";

/** For a menu item, which closes before a button could show that it copied. */
export async function copyText(value: string, what: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(value);
    toaster.create({ type: "success", title: `${what} copied` });
  } catch {
    toaster.create({ type: "error", title: `${what} could not be copied`, description: value });
  }
}
