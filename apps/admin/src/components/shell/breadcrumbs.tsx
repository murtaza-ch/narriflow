import { Breadcrumb } from "@chakra-ui/react";
import { Link, useLocation } from "@tanstack/react-router";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { navItemFor } from "../../lib/navigation";

const BreadcrumbContext = createContext<{
  label: string | null;
  setLabel(label: string | null): void;
}>({ label: null, setLabel: () => {} });

export function BreadcrumbProvider({ children }: { children: ReactNode }) {
  const [label, setLabel] = useState<string | null>(null);
  return <BreadcrumbContext.Provider value={{ label, setLabel }}>{children}</BreadcrumbContext.Provider>;
}

/** A detail page names its own crumb; until then the URL's ID stands in. */
export function useBreadcrumbLabel(label: string): void {
  const { setLabel } = useContext(BreadcrumbContext);
  useEffect(() => {
    setLabel(label);
    return () => setLabel(null);
  }, [label, setLabel]);
}

export function Breadcrumbs() {
  const { pathname } = useLocation();
  const { label } = useContext(BreadcrumbContext);
  const entry = navItemFor(pathname);
  const record = pathname.split("/")[2];
  const current = label ?? (record ? decodeURIComponent(record) : null);

  return (
    <Breadcrumb.Root size="sm" minW="0">
      <Breadcrumb.List flexWrap="nowrap">
        {/* A phone has room for one crumb: the current one. */}
        <Breadcrumb.Item whiteSpace="nowrap" display={{ base: current ? "none" : "inline-flex", sm: "inline-flex" }}>
          {current && entry ? (
            <Breadcrumb.Link asChild>
              <Link to={entry.to}>{entry.label}</Link>
            </Breadcrumb.Link>
          ) : (
            <Breadcrumb.CurrentLink>{entry?.label ?? "Admin"}</Breadcrumb.CurrentLink>
          )}
        </Breadcrumb.Item>
        {current ? (
          <>
            <Breadcrumb.Separator display={{ base: "none", sm: "inline-flex" }} />
            <Breadcrumb.Item minW="0">
              <Breadcrumb.CurrentLink truncate maxW={{ base: "14ch", sm: "24ch", md: "40ch" }}>
                {current}
              </Breadcrumb.CurrentLink>
            </Breadcrumb.Item>
          </>
        ) : null}
      </Breadcrumb.List>
    </Breadcrumb.Root>
  );
}
