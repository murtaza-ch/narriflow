import { Button } from "@narriflow/ui/components/button";
import { Link } from "@tanstack/react-router";

/** Grants and overrides are made on a Workspace, so an empty list points there. */
export const ToWorkspaces = () => (
  <Button asChild size="sm" variant="outline">
    <Link to="/workspaces">Go to workspaces</Link>
  </Button>
);
