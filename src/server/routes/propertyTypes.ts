// A context's property types (docs/protocol.md's Property types): one key's
// type set from a document's Properties, and the values in use its Select
// and List fields suggest.
import type { Hono } from "hono";
import type { PropertyTypeRequestBody, PropertyTypesResponse, PropertyValuesResponse } from "../../protocol/api.ts";
import { hasFixedType, propertyFields, readPropertyType } from "../../protocol/propertyTypes.ts";
import { formatRootedPath } from "../../protocol/rootedPath.ts";
import { type PlaceTypes, placeTypes, propertyValuesInUse, setPropertyType } from "../propertyTypes.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import type { Incoming, RouteContext } from "./shared.ts";

function answer(place: PlaceTypes): PropertyTypesResponse {
  return { fields: propertyFields(place.types), typedIn: place.typedIn, context: place.context };
}

export function mountPropertyTypeRoutes(app: Hono, { spaceRoot }: RouteContext): void {
  app.all("/api/space/property-type", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<PropertyTypeRequestBody>;
    if (typeof body.path !== "string") return c.text("path must be a document's path", 400);
    const key = typeof body.key === "string" ? body.key.trim() : "";
    if (!key || hasFixedType(key)) return c.text("key must be a key whose type a context sets", 400);
    const field = body.type === null ? undefined : readPropertyType(body.type);
    if (body.type !== null && (!field || field.unknownType !== undefined)) {
      return c.text("type must be a property type", 400);
    }
    const rooted = formatRootedPath(resolveRootedPath(spaceRoot, body.path, "read").rooted);
    const place = placeTypes(spaceRoot, rooted);
    const { root } = resolveRootedPath(spaceRoot, rooted, "read").rooted;
    const top = formatRootedPath({ root, path: "" });
    const target = place.typedIn[key] ?? (body.here === true ? place.context : top);
    setPropertyType(spaceRoot, target, key, field);
    return c.json<PropertyTypesResponse>(answer(placeTypes(spaceRoot, rooted)));
  });

  app.all("/api/space/property-values", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);

    const target = c.req.query("path");
    const key = c.req.query("key");
    if (target === undefined || !key) return c.text("Missing path or key query parameter", 400);
    const rooted = formatRootedPath(resolveRootedPath(spaceRoot, target, "read").rooted);
    return c.json<PropertyValuesResponse>({ values: await propertyValuesInUse(spaceRoot, rooted, key) });
  });
}
