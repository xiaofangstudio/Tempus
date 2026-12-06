/* 本地跑一个 .co：cargo run --example run -- 路径 */
fn main() {
    let path = std::env::args().nth(1).expect("用法：run <脚本路径>");
    let p = std::path::PathBuf::from(&path);
    let src = std::fs::read_to_string(&p).expect("读不了脚本");
    let base = p.parent().map(|d| d.to_path_buf());
    let h = std::thread::Builder::new()
        .stack_size(64 * 1024 * 1024)
        .spawn(move || match copper::run_from("main.co", &src, base.as_deref()) {
            Ok(o) => println!("OK\n{}", o.output),
            Err(e) => {
                eprintln!("ERR {}", e);
                std::process::exit(1);
            }
        })
        .unwrap();
    h.join().unwrap();
}
