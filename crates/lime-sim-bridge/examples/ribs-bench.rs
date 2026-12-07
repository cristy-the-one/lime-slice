fn main() {
    let path = std::env::args().nth(1).expect("wall request JSON path");
    let body = std::fs::read_to_string(path).unwrap();
    let started = std::time::Instant::now();
    let result = lime_sim_bridge::ribs::plan_ribs_json(&body);
    let parsed: serde_json::Value = serde_json::from_str(&result).expect("planner JSON");
    assert_eq!(parsed["ok"], true, "{result}");
    println!("{result}");
    eprintln!("plan: {:.6} seconds", started.elapsed().as_secs_f64());
}
