// Stand-in for '@inductiveautomation/perspective-client', which is a global (PerspectiveClient)
// in a real Perspective page and has no package to import in unit tests. Tests vi.mock it.
export class ComponentStoreDelegate {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    constructor(_store: unknown) {}
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    fireEvent(_name: string, _payload: Record<string, unknown>): void {}
}
export const ComponentRegistry = { register: () => undefined };
