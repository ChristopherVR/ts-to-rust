// Node driver: the same program the Rust host runs.
import { runPipeline } from './pipeline';

runPipeline().then(report => console.log(report));
