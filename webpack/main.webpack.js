const webpack = require("webpack");
const externals = require("./externals");

module.exports = {
  resolve: {
    extensions: [".ts", ".js"],
  },
  entry: "./electron/main.ts",
  // Only the public key is embedded. A runtime environment variable cannot replace it.
  plugins: [new webpack.DefinePlugin({
    SDA_UPDATE_PUBLIC_KEY: JSON.stringify(process.env.SDA_UPDATE_PUBLIC_KEY || ""),
  })],
  module: {
    rules: require("./rules.webpack"),
  },
  // externals задаются одним списком в webpack/externals.js — тот же список
  // forge.config.js копирует в собранное приложение.
  externals: Object.fromEntries(externals.map((name) => [name, name])),
};
