use larper_tui::app::{CliArgs, run};
use larper_tui::crate_version;
use std::env;
use std::process;

fn main() {
    let raw_args: Vec<String> = env::args().skip(1).collect();
    let arg_refs: Vec<&str> = raw_args.iter().map(String::as_str).collect();
    let cli = match CliArgs::parse(arg_refs) {
        Ok(c) => c,
        Err(err) => {
            eprintln!("error: {err}\n\n{}", CliArgs::usage());
            process::exit(2);
        }
    };

    if cli.show_help {
        println!("{}", CliArgs::usage());
        return;
    }
    if cli.show_version {
        println!("larper-tui {}", crate_version());
        return;
    }

    if let Err(err) = run(cli) {
        eprintln!("larper-tui error: {err}");
        process::exit(1);
    }
}
