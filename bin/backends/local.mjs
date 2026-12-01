// The local backend: this machine only. It is what `channels` runs with when no adapter is set (CHANNELS_ADAPTER),
// which is every install of this repo on its own. Every task here runs through the core's own harnesses
// (bin/harness/), so this backend reaches no other machine and offers no extra features.
export function createBackend({ machine }) {
  return {
    id: 'local',
    features: [],
    async machines() {
      return [{ name: machine, connected: true }];
    },
  };
}

export default createBackend;
