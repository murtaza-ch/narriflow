import type { MDXComponents } from "mdx/types";
import { Accordion, AccordionGroup } from "@/app/(docs)/_components/mdx/accordion";
import { Check, Info, Note, Tip, Warning } from "@/app/(docs)/_components/mdx/callout";
import { Card, CardGroup } from "@/app/(docs)/_components/mdx/card";
import { CodeBlock } from "@/app/(docs)/_components/mdx/code";
import { H2, H3, H4 } from "@/app/(docs)/_components/mdx/heading";
import { A } from "@/app/(docs)/_components/mdx/link";
import { Step, Steps } from "@/app/(docs)/_components/mdx/steps";
import { Table } from "@/app/(docs)/_components/mdx/table";
import { ZoomImage } from "@/app/(docs)/_components/mdx/zoom-image";

/**
 * What a post can use: the generic docs components by direct import, styled for
 * paper by `.lx-prose` in blog.css. Docs chrome and API fields stay in the docs.
 */
export const blogMdxComponents: MDXComponents = {
  a: A,
  h2: H2,
  h3: H3,
  h4: H4,
  img: ZoomImage,
  pre: CodeBlock,
  table: Table,
  Accordion,
  AccordionGroup,
  Card,
  CardGroup,
  Check,
  Info,
  Note,
  Step,
  Steps,
  Tip,
  Warning,
};
