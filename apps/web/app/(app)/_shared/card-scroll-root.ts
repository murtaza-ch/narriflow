"use client";

import { createContext } from "react";

/**
 * The element a gallery's cards scroll inside (a dialog or panel body), so "near" is measured against it; without one,
 * the viewport. Its own module, so a scroller can provide it without loading the card clips' manifest.
 */
export const CardScrollRoot = createContext<Element | null>(null);
