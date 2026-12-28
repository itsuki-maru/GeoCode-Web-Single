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
    async init(): Promise<void> {
      this.appInitData.portableRecords = false;
      try {
        const response = await axios.get(getAppIniturl);
        if (response) {
          this.appInitData.appTitle = response.data["app_title"];
          this.appInitData.maxUploadFileSizeMb = parseUploadFileSizeMb(
            response.data.max_upload_file_size_mb,
          );
          this.appInitData.allowUserAccountCreate = response.data["allow_user_account_create"];
          this.appInitData.allowUserUpdatePassword = response.data["allow_user_update_password"];
          this.appInitData.passkeyEnabled = response.data.passkey_enabled === true;
          this.appInitData.passkeyOrigin = response.data.passkey_origin ?? null;
          this.appInitData.allowOrigins = response.data["allow_origins"];
          this.appInitData.portableRecords = response.data.capabilities?.portable_records === true;
        }
      } catch (error) {
        console.error("Init data get error.");
      }
    },
    // クリア
    clear() {
      this.appInitData = { ...DEFAULT_STATE };
    },
  },
});
