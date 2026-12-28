import { inject } from "vue";
import type { ApplicationInit } from "./interface";

// 従来のサーバーでは capabilities がない。オフライン指定時は個別設定に優先する。
export function applicationFeatures(capabilities?: ApplicationInit["capabilities"]) {
  const offline = capabilities?.offline === true;
  return {
    offline,
    sharing: !offline && capabilities?.sharing !== false,
    publicForms: !offline && capabilities?.public_forms !== false,
    live: !offline && capabilities?.live !== false,
    externalServices: !offline && capabilities?.external_services !== false,
  };
}

export const useApplicationFeatures = () => inject("applicationFeatures", applicationFeatures());
