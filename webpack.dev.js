const { merge } = require('webpack-merge');

const common = require('./webpack.common');
const localServerDiscovery = require('./scripts/localServerDiscovery');

module.exports = merge(common, {
    // In order for live reload to work we must use "web" as the target not "browserslist"
    target: process.env.WEBPACK_SERVE ? 'web' : 'browserslist',
    mode: 'development',
    devtool: 'eval-cheap-module-source-map',
    module: {
        rules: [
            {
                test: /\.(js|jsx|ts|tsx)$/,
                exclude: /node_modules/,
                enforce: 'pre',
                use: ['source-map-loader']
            }
        ]
    },
    devServer: {
        compress: true,
        setupMiddlewares(middlewares) {
            middlewares.unshift({
                name: 'local-server-discovery',
                path: '/local-server-discovery',
                middleware: localServerDiscovery
            });
            return middlewares;
        },
        client: {
            overlay: {
                errors: true,
                warnings: false
            }
        }
    }
});
