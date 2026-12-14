import { baseUrl } from "@/setting";

export const getTokenUrl = baseUrl + "/account/token";
export const getUsersUrl = baseUrl + "/admin/users";
export const resetUserPasswordUrl = baseUrl + "/admin/user/password-reset/";
export const unlockUserAccountUrl = baseUrl + "/admin/user/unlock/";
export const getUserUrl = baseUrl + "/account/auth";
export const accountInfoUrl = baseUrl + "/account/info";
export const passkeysUrl = baseUrl + "/account/passkeys";
export const passkeyReauthUrl = passkeysUrl + "/reauth/start";
export const passwordLoginUrl = (userId: string) =>
  getUsersUrl + "/" + encodeURIComponent(userId) + "/password-login";
export const revokeAllPasskeysUrl = (userId: string) =>
  getUsersUrl + "/" + encodeURIComponent(userId) + "/passkeys/revoke-all";
export const refreshTokenUrl = baseUrl + "/account/refresh";
export const createUserUrl = baseUrl + "/admin/user/create";
export const getAppIniturl = baseUrl + "/app-init";
export const liveLocationPermissionUrl = baseUrl + "/admin/users/";
export const adminLiveLocationsUrl = baseUrl + "/admin/live-locations";
export const adminLiveMapsUrl = baseUrl + "/admin/live-maps";

export const adminLiveMapLayersUrl = baseUrl + "/admin/live-map-layers";
export const adminMapDisplaySettingsUrl = baseUrl + "/admin/map-display-settings";
export const adminBackgroundMapsUrl = baseUrl + "/admin/background-maps";
export const adminTileServerSettingsUrl = baseUrl + "/admin/tile-server-settings";
export const adminAiSettingsUrl = baseUrl + "/admin/ai-settings";

export const adminGoogleMapsSettingsUrl = baseUrl + "/admin/google-maps-settings";
export const adminGoogleMapsRoutesSettingsUrl = adminGoogleMapsSettingsUrl + "/routes";
export const adminOsrmSettingsUrl = baseUrl + "/admin/osrm-settings";
