type LandingMenu = {
  path?: string;
  landingRole?: string;
  permissionCode?: string;
  visible?: boolean;
  submenu?: LandingMenu[];
};

// Only use an unambiguous local leaf from the server-filtered menu tree.
export function roleLanding(
  menus: LandingMenu[],
  roles: string[],
  allowed: (code: string) => boolean,
): string | undefined {
  const paths = new Set<string>();
  function visit(items: LandingMenu[]) {
    for (const item of items) {
      if (item.visible === false) continue;
      if (item.submenu?.length) {
        visit(item.submenu);
        continue;
      }
      if (!item.landingRole || !roles.includes(item.landingRole)) continue;
      if (!item.permissionCode || !allowed(item.permissionCode)) continue;
      if (item.path && /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(item.path)
          && item.path !== '/home' && item.path !== '/login') paths.add(item.path);
    }
  }
  visit(menus);
  return paths.size === 1 ? [...paths][0] : undefined;
}
