import type { MapObjectData, ShapeData } from "@/interface";
import { baseUrl } from "@/setting";
import { createMapCacheAccount } from "../../../template-scripts/src/map/common/map-cache-account";

export const {
  mapPersistence,
  verifiedMapSession,
  selectMapAccount,
  revokeMapAccount,
  watchMapAccount,
  patchMapRecord,
} = createMapCacheAccount<MapObjectData, ShapeData>(baseUrl);
