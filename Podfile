platform :ios, '17.0'

use_frameworks!

target 'OPLLink' do
  pod 'TXIMSDK_Plus_iOS_XCFramework', '9.0.7665'
end

target 'OPLLinkTests' do
  inherit! :search_paths
  pod 'TXIMSDK_Plus_iOS_XCFramework', '9.0.7665'
end

target 'OPLLinkUITests' do
  inherit! :search_paths
  pod 'TXIMSDK_Plus_iOS_XCFramework', '9.0.7665'
end

post_install do |installer|
  installer.pods_project.targets.each do |target|
    target.build_configurations.each do |config|
      config.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '17.0'
    end
  end
end
