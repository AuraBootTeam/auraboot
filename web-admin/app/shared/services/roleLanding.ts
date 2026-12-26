type LandingMenu = {
  name?: string;
  nameKey?: string;
  path?: string;
  landingRole?: string;
  permissionCode?: string;
  visible?: boolean;
  submenu?: LandingMenu[];
};

// Collect distinct local leaves from the server-filtered menu tree.
export function roleLandingOptions(
  menus: LandingMenu[],
  roles: string[],
  allowed: (code: string) => boolean,
) {
  const paths = new Map<string, { path: string; name?: string; nameKey?: string }>();
  function visit(items: LandingMenu[]) {
    for (const item of items) {
      if (item.visible === false) continue;
      if (item.submenu?.length) {
        visit(item.submenu);
        continue;
      }
      if (!item.landingRole || !roles.includes(item.landingRole)) continue;
      if (!item.permissionCode || !allowed(item.permissionCode)) continue;
      if (
        item.path &&
        /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(item.path) &&
        item.path !== '/home' &&
        item.path !== '/login' &&
        !paths.has(item.path)
      ) {
        paths.set(item.path, { path: item.path, name: item.name, nameKey: item.nameKey });
      }
    }
  }
  visit(menus);
  return [...paths.values()];
}

export function roleLanding(...args: Parameters<typeof roleLandingOptions>): string | undefined {
  const options = roleLandingOptions(...args);
  return options.length === 1 ? options[0].path : undefined;
}
