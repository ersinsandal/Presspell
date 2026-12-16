Pod::Spec.new do |s|
  s.name = 'StoryShare'
  s.version = '0.1.0'
  s.summary = 'Presspell native Story handoff'
  s.description = s.summary
  s.license = { :type => 'UNLICENSED' }
  s.author = 'Presspell'
  s.homepage = 'https://example.invalid'
  s.platforms = { :ios => '16.4' }
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,mm,swift}'
end
