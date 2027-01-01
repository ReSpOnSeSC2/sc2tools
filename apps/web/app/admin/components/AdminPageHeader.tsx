import { PageHeader, type PageHeaderProps } from "@/components/ui/PageHeader";
import { AdminHelpLink } from "./AdminFragments";

/** Shared admin page anatomy; auth-forbidden branches render before this. */
export function AdminPageHeader({ anchor, actions, className = "", ...props }: PageHeaderProps & { anchor: string }) {
  return <PageHeader {...props} className={`admin-page-header ${className}`} eyebrow="Admin" actions={<>{actions}<AdminHelpLink anchor={anchor} /></>} />;
}
