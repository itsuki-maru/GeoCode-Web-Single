import { defineStore } from "pinia";
import type { ApplicationInit } from "../interface";
import axios from "axios";
import { getAppIniturl } from "@/router/urls";
import {
  DEFAULT_UPLOAD_FILE_SIZE_MB,
  parseUploadFileSizeMb,
} from "../../../template-scripts/src/media/upload-limit";

const DEFAULT_STATE: ApplicationInit = {
  appTitle: "",
  maxUploadFileSizeMb: DEFAULT_UPLOAD_FILE_SIZE_MB,
  allowUserAccountCreate: false,
  allowUserUpdatePassword: false,
  passkeyEnabled: false,
  passkeyOrigin: null,
  allowOrigins: "",
};

interface State {
  appInitData: ApplicationInit;
}

export const useApplicationInitStore = defineStore("appInits", {
  state: (): State => {
    return {
      appInitData: { ...DEFAULT_STATE },
    };
  },
  actions: {
    async init(): Promise<boolean> {
      try {
        const { data } = await axios.get(getAppIniturl, { timeout: 15_000 });
        if (typeof data?.app_title !== "string" || typeof data.allow_origins !== "string") {
          return false;
        }
        const capabilities = data.capabilities;
        if (
          capabilities !== undefined &&
          (!capabilities ||
            typeof capabilities !== "object" ||
            Array.isArray(capabilities) ||
            [
              "offline",
              "sharing",
              "public_forms",
              "live",
              "external_services",
              "local_routing",
            ].some((key) => key in capabilities && typeof capabilities[key] !== "boolean"))
        )
          return false;
        this.appInitData = {
          appTitle: data.app_title,
          maxUploadFileSizeMb: parseUploadFileSizeMb(data.max_upload_file_size_mb),
          allowUserAccountCreate: data.allow_user_account_create === true,
          allowUserUpdatePassword: data.allow_user_update_password === true,
          passkeyEnabled: data.passkey_enabled === true,
          passkeyOrigin: data.passkey_origin ?? null,
          allowOrigins: data.allow_origins,
          capabilities,
        };
        return true;
      } catch {
        console.error("Init data get error.");
        return false;
      }
    },
    // クリア
    clear() {
      this.appInitData = { ...DEFAULT_STATE };
    },
  },
});
