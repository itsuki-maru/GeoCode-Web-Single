import { defineStore } from "pinia";
import type { UserData } from "@/interface";
import { getUsersUrl } from "@/router/urls";
import apiClient from "@/axiosClient";

interface State {
  usersList: Map<string, UserData>;
  listRequestId: number;
  listError: boolean;
}

export const useUsersStore = defineStore("user", {
  state: (): State => {
    return {
      usersList: new Map<string, UserData>(),
      listRequestId: 0,
      listError: false,
    };
  },
  getters: {
    getById: (state) => {
      return (id: string): UserData => {
        const user = state.usersList.get(id) as UserData;
        return user;
      };
    },
  },
  actions: {
    async initList(): Promise<void> {
      const requestId = ++this.listRequestId;
      try {
        const response = await apiClient.get(getUsersUrl);
        // 別の行の更新後に古い一覧が届いても、最新の権限を上書きしない。
        if (requestId !== this.listRequestId) return;
        this.usersList.clear();
        const usersData = response.data;
        for (let key in usersData) {
          this.usersList.set(usersData[key]["id"], {
            id: usersData[key]["id"],
            username: usersData[key]["username"],
            create_at: usersData[key]["create_at"],
            is_superuser: usersData[key]["is_superuser"],
            is_locked: usersData[key]["is_locked"],
            can_share_live_location: usersData[key]["can_share_live_location"],
            password_login_allowed: usersData[key].password_login_allowed,
            password_login_revision: usersData[key].password_login_revision,
            has_verified_passkey: usersData[key].has_verified_passkey,
            passkey_count: usersData[key].passkey_count,
            passkey_revision: usersData[key].passkey_revision,
          });
        }
        let sortedDsc = new Map(
          [...this.usersList.entries()].sort((a, b) => (a[0] > b[0] ? 1 : -1)).reverse(),
        );
        this.usersList = sortedDsc;
        this.listError = false;
      } catch (error) {
        if (requestId === this.listRequestId) this.listError = true;
        console.log("Init List Error.");
      }
    },
  },
});
