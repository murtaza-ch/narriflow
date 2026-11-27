import type { ComponentProps } from "react";
import type { MDXComponents } from "mdx/types";
import { Accordion, AccordionGroup } from "@/app/(docs)/_components/mdx/accordion";
import { Check, Info, Note, Tip, Warning } from "@/app/(docs)/_components/mdx/callout";
import { Card, CardGroup } from "@/app/(docs)/_components/mdx/card";
import { CodeBlock } from "@/app/(docs)/_components/mdx/code";
import { H2, H3, H4 } from "@/app/(docs)/_components/mdx/heading";
import { A } from "@/app/(docs)/_components/mdx/link";
import { Step, Steps as DocsSteps } from "@/app/(docs)/_components/mdx/steps";
import { Table } from "@/app/(docs)/_components/mdx/table";
import { ZoomImage } from "@/app/(docs)/_components/mdx/zoom-image";
import { Compare, Figure, Video, YouTube } from "./media";

/** The docs steps without their connecting thread: the blog separates with space only. */
function Steps(props: ComponentProps<typeof DocsSteps>) {
  return (
    <div className="lx-steps">
      <DocsSteps {...props} />
    </div>
  );
}

/**
 * What a post can use: the blog's media components, plus the generic docs components
 * by direct import, styled for paper by `.lx-prose` in blog.css. Docs chrome and API
 * fields stay in the docs.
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
  Compare,
  Figure,
  Info,
  Note,
  Step,
  Steps,
  Tip,
  Video,
  Warning,
  YouTube,
};
