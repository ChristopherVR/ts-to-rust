interface Todo { id: number; text: string; done: boolean }
interface State { todos: Todo[]; filter: 'all' | 'active' | 'done'; nextId: number }
type Action = { type: 'add'; text: string } | { type: 'toggle'; id: number } | { type: 'remove'; id: number } | { type: 'filter'; filter: State['filter'] };
type Reducer<S, A> = (state: S, action: A) => S;
type Listener = () => void;
type Middleware<S, A> = (store: { getState: () => S; dispatch: (a: A) => void }) => (next: (a: A) => void) => (a: A) => void;
function createStore<S, A>(reducer: Reducer<S, A>, initial: S, middlewares: Middleware<S, A>[] = []) {
  let state = initial;
  const listeners = new Set<Listener>();
  const getState = () => state;
  const base = (action: A) => { state = reducer(state, action); listeners.forEach(l => l()); };
  let dispatch: (a: A) => void = base;
  const api = { getState, dispatch: (a: A) => dispatch(a) };
  dispatch = middlewares.map(m => m(api)).reduceRight((next, m) => m(next), base);
  return { getState, dispatch: api.dispatch, subscribe(l: Listener) { listeners.add(l); return () => { listeners.delete(l); }; } };
}
const initial: State = { todos: [], filter: 'all', nextId: 1 };
const reducer: Reducer<State, Action> = (state, action) => {
  switch (action.type) {
    case 'add': return { ...state, todos: [...state.todos, { id: state.nextId, text: action.text, done: false }], nextId: state.nextId + 1 };
    case 'toggle': return { ...state, todos: state.todos.map(t => t.id === action.id ? { ...t, done: !t.done } : t) };
    case 'remove': return { ...state, todos: state.todos.filter(t => t.id !== action.id) };
    case 'filter': return { ...state, filter: action.filter };
  }
};
const visible = (s: State) => s.todos.filter(t => s.filter === 'all' || (s.filter === 'done') === t.done);
export function main(): string {
  const log: string[] = [];
  const logger: Middleware<State, Action> = store => next => action => { log.push(`> ${action.type} (${store.getState().todos.length})`); next(action); log.push(`< ${store.getState().todos.length}`); };
  const store = createStore(reducer, initial, [logger]);
  let calls = 0;
  const off = store.subscribe(() => { calls++; });
  store.dispatch({ type: 'add', text: 'write' });
  store.dispatch({ type: 'add', text: 'test' });
  store.dispatch({ type: 'toggle', id: 1 });
  off();
  store.dispatch({ type: 'filter', filter: 'done' });
  log.push(JSON.stringify(visible(store.getState())), String(calls));
  return log.join('\n');
}
