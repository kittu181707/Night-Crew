import { tool, ToolRegistry, ProviderRegistry, OmegaRuntime, AgentWorkflowRunner, defineWorkflow, inputStep, agentStep, outputStep, type ModelProvider, type AgentWorkflowCheckpoint } from '@future-agi/omega-core';

export const roles = ['scout', 'triage', 'fixer', 'verifier', 'merger', 'reporter'] as const;
export type Role = typeof roles[number];

export async function orchestrate(
  input: { id: string },
  handlers: Record<Role, () => Promise<void>>,
  save: (checkpoint: AgentWorkflowCheckpoint) => void,
  checkpoint?: AgentWorkflowCheckpoint
): Promise<void> {
  const tools = new ToolRegistry();
  const executed = new Set<Role>();

  let failure: Error | undefined;
  const provider: ModelProvider = {
    id: 'dispatch',
    supports: ['text'],
    async generate(r) {
      const name = 'run_' + r.agent.id;
      if (r.tools.length !== 1 || r.tools[0]?.name !== name) {
        throw new Error('Unexpected scope');
      }
      if (r.messages.at(-1)?.role === 'tool') {
        return { content: 'completed' };
      }
      return { content: '', toolCalls: [{ id: name, name, arguments: {} }] };
    },
  };

  const agents = roles.map((role) => {
    const name = 'run_' + role;
    tools.register(
      tool({
        name,
        description: 'Run isolated ' + role + ' stage',
        inputSchema: {},
        async execute() {
          if (failure) throw failure;
          try {
            if (executed.has(role)) throw new Error('Duplicate Omega tool dispatch');
            executed.add(role);
            await handlers[role]();
          } catch (error) {
            failure = error instanceof Error ? error : new Error('Stage failed');
            throw failure;
          }
          return { stage: role };
        },
      })
    );
    return {
      id: role,
      name: role,
      model: provider.id,
      instructions: 'Execute only the bound role.',
      tools: [name],
    };
  });

  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(provider),
  });

  const workflow = defineWorkflow({
    id: 'nightcrew',
    name: 'Night Crew',
    steps: [
      inputStep(),
      ...agents.map((a) => agentStep(a.id, a, { input: 'Start stage.' })),
      outputStep('final', { inputFrom: 'nodes.reporter.content' }),
    ],
  }).workflow;

  const runner = new AgentWorkflowRunner({
    runtime,
    agents,
    onCheckpoint(snapshot) {
      if (!failure && snapshot.phase !== 'failed') save(snapshot);
    },
  });

  const result = checkpoint
    ? await runner.resume(workflow, { input }, { checkpoint })
    : await runner.run(workflow, { input });

  if (failure) throw failure;
  if (result.status !== 'succeeded') throw new Error('Omega workflow failed');
}
