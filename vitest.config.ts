import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@xian-tech/client/matrict-product": new URL("../xian-js/packages/client/src/matrict-product.ts",import.meta.url).pathname,
      "@xian-tech/client/matrict": new URL("../xian-js/packages/client/src/matrict/index.ts",import.meta.url).pathname,
      "@xian-tech/client": new URL("../xian-js/packages/client/src/index.ts", import.meta.url)
        .pathname,
      "@xian-tech/provider": new URL(
        "../xian-js/packages/provider/src/index.ts",
        import.meta.url
      ).pathname,
      "@xian-tech/wallet-core": new URL(
        "./packages/wallet-core/src/index.ts",
        import.meta.url
      ).pathname
    }
  },
  test: {
    include: [
      "packages/*/tests/**/*.test.ts",
      "apps/*/src/**/*.test.ts"
    ]
  }
});
