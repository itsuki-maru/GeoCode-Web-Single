import { defineStore } from "pinia";
import { useMapObjectStore } from "./mapobjects";
import { revokeMapAccount, selectMapAccount } from "./map-persistence";
import { useShapeStore } from "./shapes";
import { useLayersStore } from "./layers";
import { useImageStore } from "./images";
import { useMarkerIconStore } from "./markerIcons";

function clearAccountData() {
  useMapObjectStore().resetCache();
  useShapeStore().resetCache();
  useLayersStore().clearLayers();
  useImageStore().imageList.clear();
  useMarkerIconStore().icons = [];
}

export const useAuthStore = defineStore("auth", {
  state: () => ({
    accountId: "",
    identityEpoch: 0,
    isAuthenticated: true, // デフォルトでは認証されているとする
    isReauthenticationPending: false,
    isTokenRotationPending: false,
  }),
  actions: {
    setAccount(id: string) {
      if (this.accountId && this.accountId !== id) {
        ++this.identityEpoch;
        this.isTokenRotationPending = false;
        revokeMapAccount();
        clearAccountData();
      }
      selectMapAccount(id);
      this.accountId = id;
      useMapObjectStore().setAccount(id);
      useShapeStore().setAccount(id);
    },
    beginReauthentication() {
      this.isReauthenticationPending = true;
    },
    cancelReauthentication() {
      this.isReauthenticationPending = false;
    },
    beginTokenRotation() {
      this.isTokenRotationPending = true;
    },
    endTokenRotation() {
      this.isTokenRotationPending = false;
    },
    login() {
      ++this.identityEpoch;
      if (this.accountId) {
        revokeMapAccount();
        this.accountId = "";
        clearAccountData();
      }
      this.isAuthenticated = true;
      this.isReauthenticationPending = false;
      this.isTokenRotationPending = false;
    },
    logout(purge = true) {
      if (!this.isAuthenticated && !this.accountId) return;
      ++this.identityEpoch;
      revokeMapAccount(purge);
      this.accountId = "";
      clearAccountData();
      this.isAuthenticated = false;
      this.isReauthenticationPending = false;
      this.isTokenRotationPending = false;
    },
  },
});
