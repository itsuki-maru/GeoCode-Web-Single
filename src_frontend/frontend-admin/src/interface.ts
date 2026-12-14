interface LoginUser {
  username?: string;
  isAuthenticated: boolean;
}

interface UserData {
  id: string;
  username: string;
  create_at: string;
  is_superuser: boolean;
  is_locked: boolean;
  can_share_live_location: boolean;
  password_login_allowed: boolean;
  password_login_revision: number;
  has_verified_passkey: boolean;
  passkey_count: number;
  passkey_revision: string;
}

interface LockedUserData {
  id: string;
  username: string;
  is_locked: boolean;
}

interface UpdateUserData {
  id: string;
  username: string;
  new_password: string;
  is_superuser: boolean;
}

// アプリケーションの起動時情報
interface ApplicationInit {
  appTitle: string;
  allowUserAccountCreate: boolean;
  passkeyEnabled: boolean;
  passkeyOrigin: string | null;
  allowOrigins: string; // 例: http://localhost:3000,www.example.com
}

export type { LoginUser, UserData, UpdateUserData, LockedUserData, ApplicationInit };
