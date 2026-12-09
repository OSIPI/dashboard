import { PYODIDE_VERSION } from './browser-ivim';

type PythonRuntime = {
	loadPackage: (names: string[]) => Promise<void>;
	runPythonAsync: (code: string) => Promise<unknown>;
	globals: { set: (name: string, value: unknown) => void; delete: (name: string) => void };
};

const base = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const wheel =
	'https://files.pythonhosted.org/packages/14/f7/580e8c8337f1164b0b48e8cdcfaf7405ec8db7bc14d76484a1dbc7c51e53/osipy-0.1.4-py3-none-any.whl';

export async function loadBrowserPython() {
	const { loadPyodide } = (await import(/* @vite-ignore */ `${base}pyodide.mjs`)) as {
		loadPyodide: (options: { indexURL: string }) => Promise<PythonRuntime>;
	};
	const python = await loadPyodide({ indexURL: base });
	await python.loadPackage(['numpy', 'micropip']);
	python.globals.set('osipy_wheel_url', wheel);
	try {
		await python.runPythonAsync(`
import micropip
await micropip.install(osipy_wheel_url, deps=False)
`);
	} finally {
		python.globals.delete('osipy_wheel_url');
	}
	return python;
}
