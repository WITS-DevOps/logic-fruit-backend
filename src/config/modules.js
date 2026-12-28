/** Lets people manage employees and roles, within the limits of canGrant (adminUserService). */
export const TEAM_MODULE = "team";

/**
 * The parts of the CMS a role can give access to, and the API routes that belong to each.
 * A new CMS module only has to be added here to be protected and to show up in the roles.
 */
export const MODULES = [
  { id: "blogs", label: "Blogs", route: "blogs", uploadFolders: ["blogs"] },
  { id: "news", label: "News", route: "news", uploadFolders: ["news"] },
  { id: "whitepapers", label: "Whitepapers", route: "whitepapers", uploadFolders: ["whitepapers"] },
  { id: "products", label: "Products", route: "products", uploadFolders: ["products"] },
  { id: "jobs", label: "Job Openings", route: "jobs", uploadFolders: ["careers", "jobs"] },
  { id: "inquiries", label: "Form Inquiries", route: "inquiries" },
  { id: "emails", label: "Email Templates", route: "email-templates", uploadFolders: ["email-assets"] },
  { id: "consents", label: "Cookie Consent", route: "consents" },
  // Its routes are under /admin, which checks this module by itself
  { id: TEAM_MODULE, label: "Team & Access", route: null },
];

const firstPart = (path) => path.split("/")[1]?.toLowerCase();

/** The module an API path belongs to, e.g. "/blogs/my-post" -> blogs. */
export function findModuleOfPath(path) {
  return MODULES.find((m) => m.route === firstPart(path));
}

/** Routes every signed-in person may use. They check further by themselves where needed. */
export function isSharedPath(path) {
  return ["admin", "health", "sitemap.xml"].includes(firstPart(path));
}

export function isUploadPath(path) {
  return firstPart(path) === "upload";
}

export function canUploadAnywhere(allowed) {
  return MODULES.some((m) => m.uploadFolders && allowed.has(m.id));
}

const ownerOfFolder = (folder) => {
  const top = String(folder).split("/")[0].toLowerCase();
  return MODULES.find((m) => m.uploadFolders?.includes(top));
};

/** Folders of a module are only for people with that module. Other folders are shared. */
export function canUploadTo(folder, allowed) {
  const owner = ownerOfFolder(folder);
  return owner ? allowed.has(owner.id) : canUploadAnywhere(allowed);
}

/** Listing any other folder could include files of every module, so that takes full access. */
export function canListFolder(folder, allowed) {
  const owner = ownerOfFolder(folder);
  return owner ? allowed.has(owner.id) : MODULES.every((m) => !m.route || allowed.has(m.id));
}
