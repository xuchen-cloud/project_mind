import config from '../../vite.config.ts';

export default {
  ...config,
  test: { ...config.test, include: ['packages/dsh-ui/harness.integration.jsx'] },
};
