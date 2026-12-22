#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use lime_alloc as _;

fn main() {
    lime_slice_desktop_lib::run();
}
