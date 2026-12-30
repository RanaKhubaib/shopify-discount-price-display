// Defers loading Prisma until first use, so no-database mode
// (env-session-storage.server.js) never imports @prisma/client.
export class LazyPrismaSessionStorage {
  #storagePromise;

  #storage() {
    if (!this.#storagePromise) {
      this.#storagePromise = (async () => {
        const [{ PrismaSessionStorage }, { default: prisma }] =
          await Promise.all([
            import("@shopify/shopify-app-session-storage-prisma"),
            import("./db.server"),
          ]);
        return new PrismaSessionStorage(prisma);
      })();
    }
    return this.#storagePromise;
  }

  async storeSession(session) {
    return (await this.#storage()).storeSession(session);
  }

  async loadSession(id) {
    return (await this.#storage()).loadSession(id);
  }

  async deleteSession(id) {
    return (await this.#storage()).deleteSession(id);
  }

  async deleteSessions(ids) {
    return (await this.#storage()).deleteSessions(ids);
  }

  async findSessionsByShop(shop) {
    return (await this.#storage()).findSessionsByShop(shop);
  }
}
