declare const runtime: {
  initialize(config: object): void;
  render(id: string, source: string): Promise<{ svg: string }>;
};
export default runtime;
