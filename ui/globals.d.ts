// globals.d.ts
declare const __APP_VERSION__: string;
declare const __DNA_VERSION__: string;
declare module "*.svg" {
  const url: string;
  export default url;
}
