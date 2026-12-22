Pod::Spec.new do |s|
  s.name           = 'LocalHlsServer'
  s.version        = '1.0.0'
  s.summary        = 'Lightweight loopback HLS manifest server for Aksor fMP4 streams'
  s.description    = 'Serves in-memory HLS v7 fMP4 manifests on 127.0.0.1 for AVPlayer.'
  s.author         = 'AniPocket'
  s.homepage       = 'https://anipocket.local'
  s.platforms      = { :ios => '16.0' }
  s.source         = { :git => '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
end
