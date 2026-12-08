import type { ComponentProps } from "react";
import { NavLink, useLocation } from "react-router";

type NavigationProps = ComponentProps<typeof NavLink> & { opening?: string };

export function matchesNavigationTarget(
  pathname: string,
  search: string,
  path: string,
) {
  const target = new URL(path, "http://navigation.local");
  const current = new URLSearchParams(search);
  return (
    pathname === target.pathname &&
    [...target.searchParams].every(([key, value]) => current.get(key) === value)
  );
}

/** One renderer for expanded, collapsed and nested navigation links. */
export default function NavigationLink({ opening, ...props }: NavigationProps) {
  const location = useLocation();
  const external =
    typeof props.to === "string" && /^https?:\/\//i.test(props.to);
  const queryMismatch =
    typeof props.to === "string" &&
    props.to.includes("?") &&
    !matchesNavigationTarget(location.pathname, location.search, props.to);
  return (
    <NavLink
      {...props}
      aria-current={queryMismatch ? false : props["aria-current"]}
      className={
        typeof props.className === "function"
          ? (state) =>
              (props.className as (value: typeof state) => string)({
                ...state,
                isActive: state.isActive && !queryMismatch,
              })
          : () => props.className as string
      }
      reloadDocument={external || opening === "new"}
      target={opening === "new" ? "_blank" : undefined}
      rel={opening === "new" ? "noopener noreferrer" : undefined}
    />
  );
}
